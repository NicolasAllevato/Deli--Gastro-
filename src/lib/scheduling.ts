/**
 * Pedidos programados: el cliente pide para una hora puntual («2 pizzas para las 21:30», «mañana a las 13»).
 * Sin imports de la app (solo `hours.ts`): lo usan la app, los endpoints del bot y el Worker de WhatsApp.
 *
 * La hora se guarda en `orders.scheduled_for` como ISO UTC. Argentina no tiene horario de verano (UTC-3 fijo
 * desde 2009), así que una hora local «YYYY-MM-DDTHH:mm» sin zona se interpreta siempre como UTC-3.
 */
import { describeScheduleInline, isOpenNow } from "./agent/hours.ts";

const TIME_ZONE = "America/Argentina/Buenos_Aires";
const AR_OFFSET_MS = 3 * 60 * 60_000;
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** Claves de `global_config` (se editan sin tocar código). */
export const SCHEDULE_MIN_LEAD_KEY = "programados_anticipacion_min";
export const SCHEDULE_MAX_DAYS_KEY = "programados_max_dias";
export const SCHEDULE_PREP_LEAD_KEY = "programados_aviso_min";

export interface ScheduleSettings {
  /** Anticipación mínima (minutos) entre el pedido y la hora programada. */
  minLeadMin: number;
  /** Cuántos días hacia adelante se puede programar. */
  maxDays: number;
  /** Cuántos minutos antes de la hora el pedido pasa a «hay que empezar a prepararlo» (aviso al local, envío a Fudo). */
  prepLeadMin: number;
}

export const DEFAULT_SCHEDULE_SETTINGS: ScheduleSettings = { minLeadMin: 30, maxDays: 7, prepLeadMin: 45 };

const positiveInt = (value: unknown, fallback: number, max: number): number => {
  const n = typeof value === "string" ? Number(value.trim()) : value;
  return typeof n === "number" && Number.isFinite(n) && n >= 1 ? Math.min(Math.floor(n), max) : fallback;
};

/** Ajustes desde `global_config` (mapa clave → valor). Lo faltante o inválido toma el valor por defecto. */
export function scheduleSettingsFrom(config: Record<string, unknown> | null | undefined): ScheduleSettings {
  const c = config ?? {};
  return {
    minLeadMin: positiveInt(c[SCHEDULE_MIN_LEAD_KEY], DEFAULT_SCHEDULE_SETTINGS.minLeadMin, 24 * 60),
    maxDays: positiveInt(c[SCHEDULE_MAX_DAYS_KEY], DEFAULT_SCHEDULE_SETTINGS.maxDays, 60),
    prepLeadMin: positiveInt(c[SCHEDULE_PREP_LEAD_KEY], DEFAULT_SCHEDULE_SETTINGS.prepLeadMin, 6 * 60),
  };
}

const INPUT = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;

/**
 * Hora que dice el cliente → instante. Acepta «YYYY-MM-DDTHH:mm» (hora de Argentina) o con zona explícita
 * («…Z», «…-03:00»). Devuelve null si no se entiende o la fecha no existe (31 de febrero).
 */
export function parseScheduledInput(raw: string): Date | null {
  const m = INPUT.exec(raw.trim());
  if (!m) return null;
  const [year, month, day, hour, minute] = m.slice(1, 6).map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  const check = new Date(wall);
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  const zone = m[6];
  let offsetMs = -AR_OFFSET_MS;
  if (zone === "Z") offsetMs = 0;
  else if (zone) {
    const sign = zone.startsWith("-") ? -1 : 1;
    const digits = zone.slice(1).replace(":", "");
    const offsetHours = Number(digits.slice(0, 2));
    const offsetMinutes = Number(digits.slice(2, 4));
    // Las zonas reales van de -12:00 a +14:00 y los minutos de 00 a 59.
    if (offsetHours > 14 || offsetMinutes > 59 || (offsetHours === 14 && offsetMinutes > 0)) return null;
    offsetMs = sign * (offsetHours * 60 + offsetMinutes) * MINUTE_MS;
  }
  return new Date(wall - offsetMs);
}

interface ArParts {
  ymd: string;
  hhmm: string;
  weekday: string;
  day: number;
  month: number;
}

const WEEKDAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"] as const;

function arParts(date: Date): ArParts {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false, weekday: "short",
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const hour = String(Number(get("hour")) % 24).padStart(2, "0");
  const weekday = ({ Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 } as Record<string, number>)[get("weekday")] ?? 0;
  return {
    ymd: `${get("year")}-${get("month")}-${get("day")}`,
    hhmm: `${hour}:${get("minute")}`,
    weekday: WEEKDAYS[weekday],
    day: Number(get("day")),
    month: Number(get("month")),
  };
}

/** Días de calendario (hora de Argentina) entre `now` y `date`: 0 = hoy, 1 = mañana. */
function dayDistance(date: Date, now: Date): number {
  const a = Date.parse(`${arParts(date).ymd}T00:00:00Z`);
  const b = Date.parse(`${arParts(now).ymd}T00:00:00Z`);
  return Math.round((a - b) / DAY_MS);
}

/** «hoy a las 21:30», «mañana a las 13:00», «miércoles 3/12 a las 13:00» (para decírselo al cliente). */
export function describeScheduled(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  const p = arParts(date);
  const distance = dayDistance(date, now);
  const when = distance === 0 ? "hoy" : distance === 1 ? "mañana" : `${p.weekday} ${p.day}/${p.month}`;
  return `${when} a las ${p.hhmm}`;
}

/** Con día siempre explícito, para guardarlo en las notas del pedido: «mié 3/12 21:30». */
export function describeScheduledAbsolute(iso: string): string {
  const p = arParts(new Date(iso));
  return `${p.weekday.slice(0, 3)} ${p.day}/${p.month} ${p.hhmm}`;
}

/** Etiqueta corta del tablero: «21:30» si es hoy, «mié 3/12 21:30» otro día. */
export function describeScheduledBadge(iso: string, now: Date = new Date()): string {
  const date = new Date(iso);
  const p = arParts(date);
  return dayDistance(date, now) === 0 ? p.hhmm : `${p.weekday.slice(0, 3)} ${p.day}/${p.month} ${p.hhmm}`;
}

/** Fecha y hora actuales de Argentina para el prompt del bot: «martes 1/12/2026, 20:15». */
export function describeNowAr(now: Date = new Date()): string {
  const p = arParts(now);
  return `${p.weekday} ${p.day}/${p.month}/${p.ymd.slice(0, 4)}, ${p.hhmm}`;
}

/** Nota que se antepone a las indicaciones del pedido (llega al local y a Fudo): «PROGRAMADO mié 3/12 21:30». */
export const scheduleNote = (iso: string): string => `PROGRAMADO ${describeScheduledAbsolute(iso)}`;

export type ScheduleCode = "invalid" | "too_soon" | "too_far" | "closed";

export type ScheduleCheck =
  | { ok: true; scheduledFor: string; text: string }
  | { ok: false; code: ScheduleCode; message: string };

export interface ScheduleHours {
  open: string;
  close: string;
  days?: readonly number[];
}

const reject = (code: ScheduleCode, message: string): ScheduleCheck => ({ ok: false, code, message });

/**
 * Valida la hora pedida contra el reloj, la anticipación y el horario de atención del local.
 * Un horario de atención mal cargado no bloquea (misma regla que `isOpenNow`).
 */
export function validateSchedule(input: string, now: Date, hours: ScheduleHours, settings: ScheduleSettings = DEFAULT_SCHEDULE_SETTINGS): ScheduleCheck {
  const date = parseScheduledInput(input);
  if (!date) return reject("invalid", "No entendí la fecha y hora. Decime para qué día y a qué hora lo querés, por ejemplo «hoy a las 21:30».");
  const ahead = date.getTime() - now.getTime();
  if (ahead < settings.minLeadMin * MINUTE_MS) {
    return reject("too_soon", `Para programar un pedido necesitamos al menos ${settings.minLeadMin} minutos de anticipación. Si lo querés lo antes posible, lo pedimos ya; si no, elegí otra hora.`);
  }
  if (ahead > settings.maxDays * DAY_MS) {
    return reject("too_far", `Se puede programar con hasta ${settings.maxDays} días de anticipación. ¿Para qué día más cerca lo querés?`);
  }
  if (!isOpenNow(hours.open, hours.close, date, TIME_ZONE, hours.days)) {
    return reject("closed", `A esa hora el local está cerrado: atendemos ${describeScheduleInline(hours)}. ¿Lo querés para otra hora?`);
  }
  const scheduledFor = date.toISOString();
  return { ok: true, scheduledFor, text: describeScheduled(scheduledFor, now) };
}

/** ¿El local está cerrado por horario en este instante? Un horario mal cargado no cierra (misma regla que `isOpenNow`). */
export function closedForNow(now: Date, hours: ScheduleHours): boolean {
  return !isOpenNow(hours.open, hours.close, now, TIME_ZONE, hours.days);
}

/** Aviso del portal cuando está cerrado por horario: cuándo atiende y que puede dejar el pedido programado. */
export function closedHoursMessage(hours: ScheduleHours): string {
  return `Ahora estamos cerrados. Atendemos ${describeScheduleInline(hours)}. Dejá tu pedido programado y lo preparamos para esa hora.`;
}

/** Un horario que el cliente puede elegir en el portal. */
export interface ScheduleSlot {
  /** «YYYY-MM-DDTHH:mm» en hora de Argentina: lo que se manda al servidor. */
  value: string;
  /** El mismo instante en ISO UTC (para filtrar por anticipación en el navegador). */
  iso: string;
  /** «21:30». */
  time: string;
}

export interface ScheduleDay {
  /** «YYYY-MM-DD» (hora de Argentina). */
  date: string;
  /** «Hoy», «Mañana», «miércoles 3/12». */
  label: string;
  slots: ScheduleSlot[];
}

/** Cada cuántos minutos se ofrece un horario en el portal. */
export const SLOT_STEP_MIN = 30;

const pad2 = (n: number): string => String(n).padStart(2, "0");
const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * Horarios que el portal le ofrece al cliente: cada `stepMin` minutos, por día, solo los que `validateSchedule`
 * acepta (anticipación mínima, máximo de días y horario de atención). Días sin horarios válidos no se incluyen.
 */
export function listScheduleSlots(
  now: Date,
  hours: ScheduleHours,
  settings: ScheduleSettings = DEFAULT_SCHEDULE_SETTINGS,
  stepMin: number = SLOT_STEP_MIN,
): ScheduleDay[] {
  const baseDay = Date.parse(`${arParts(now).ymd}T00:00:00Z`);
  const days: ScheduleDay[] = [];
  for (let d = 0; d <= settings.maxDays; d++) {
    const date = new Date(baseDay + d * DAY_MS).toISOString().slice(0, 10);
    const slots: ScheduleSlot[] = [];
    for (let minute = 0; minute < 24 * 60; minute += stepMin) {
      const time = `${pad2(Math.floor(minute / 60))}:${pad2(minute % 60)}`;
      const value = `${date}T${time}`;
      // Descarte barato (sin Intl) de lo que está fuera de la ventana de anticipación.
      const at = parseScheduledInput(value);
      const ahead = at ? at.getTime() - now.getTime() : -1;
      if (ahead < settings.minLeadMin * MINUTE_MS || ahead > settings.maxDays * DAY_MS) continue;
      const checked = validateSchedule(value, now, hours, settings);
      if (checked.ok) slots.push({ value, iso: checked.scheduledFor, time });
    }
    if (slots.length === 0) continue;
    const first = new Date(slots[0].iso);
    const distance = dayDistance(first, now);
    const p = arParts(first);
    const label = distance === 0 ? "Hoy" : distance === 1 ? "Mañana" : `${capitalize(p.weekday)} ${p.day}/${p.month}`;
    days.push({ date, label, slots });
  }
  return days;
}

/**
 * Validación del pedido programado del portal: las mismas reglas que el bot (`validateSchedule`) y, si se paga con
 * Mercado Pago, la anticipación extra para que el link de pago siga vigente (`mercadoPagoLeadMin`).
 */
export function checkClientSchedule(
  input: string,
  paymentMethod: string,
  now: Date,
  hours: ScheduleHours,
  settings: ScheduleSettings = DEFAULT_SCHEDULE_SETTINGS,
): ScheduleCheck {
  const checked = validateSchedule(input, now, hours, settings);
  if (!checked.ok) return checked;
  const needed = mercadoPagoLeadMin(settings);
  if (paymentMethod === "Mercado Pago" && Date.parse(checked.scheduledFor) - now.getTime() < needed * MINUTE_MS) {
    return reject("too_soon", `Para pagar con Mercado Pago un pedido programado necesitamos al menos ${needed} minutos de anticipación. Elegí otra hora u otra forma de pago.`);
  }
  return checked;
}

/** Lo mínimo de un pedido que mira el tablero. */
export interface SchedulableOrder {
  scheduled_for?: string | null;
  created_at: string;
}

/** Hora programada (ISO UTC) de una fila de pedido, o null si es inmediato o la columna no existe todavía. */
export const scheduledForOf = (row: { scheduled_for?: string | null }): string | null => row.scheduled_for ?? null;

export const isScheduledOrder = (order: { scheduled_for?: string | null }): boolean => Boolean(order.scheduled_for);

/**
 * Estado de un pedido programado según el reloj:
 * `waiting` (falta para empezar a prepararlo), `prepare` (ya hay que empezar), `due` (pasó la hora) o `none` (no es programado).
 */
export type ScheduleState = "none" | "waiting" | "prepare" | "due";

export function scheduleState(order: { scheduled_for?: string | null }, nowMs: number, prepLeadMin: number): ScheduleState {
  if (!order.scheduled_for) return "none";
  const at = Date.parse(order.scheduled_for);
  if (!Number.isFinite(at)) return "none";
  if (nowMs >= at) return "due";
  return nowMs >= at - prepLeadMin * MINUTE_MS ? "prepare" : "waiting";
}

/**
 * Desde cuándo corre el contador de demora. Un pedido normal cuenta desde que entró; uno programado, desde que hay
 * que empezar a prepararlo (o desde que entró, si lo hicieron ya dentro de esa ventana): hasta entonces no está demorado.
 */
export function orderClockStart(order: SchedulableOrder, prepLeadMin: number): number {
  const created = Date.parse(order.created_at);
  if (!order.scheduled_for) return created;
  const at = Date.parse(order.scheduled_for);
  return Number.isFinite(at) ? Math.max(created, at - prepLeadMin * MINUTE_MS) : created;
}

/** ¿Falta tiempo para empezar a prepararlo? (no se muestra contador ni cuenta como demorado). */
export const isWaitingToStart = (order: SchedulableOrder, nowMs: number, prepLeadMin: number): boolean =>
  scheduleState(order, nowMs, prepLeadMin) === "waiting";

/**
 * Milisegundos que cuenta el contador de demora del tablero; `null` si todavía no corre (programado que espera).
 * Quien llama los pasa por `elapsedTone` para saber si está demorado.
 */
export function elapsedForLate(order: SchedulableOrder, nowMs: number, prepLeadMin: number): number | null {
  if (isWaitingToStart(order, nowMs, prepLeadMin)) return null;
  return Math.max(0, nowMs - orderClockStart(order, prepLeadMin));
}

/** Minutos que dura el link de pago de Mercado Pago (`PAYMENT_WINDOW_MINUTES`): un programado tiene que seguir válido después de eso. */
export const PAYMENT_LINK_MINUTES = 30;

/** Anticipación mínima para pagar con Mercado Pago: la mínima del local más lo que dura el link. */
export const mercadoPagoLeadMin = (settings: ScheduleSettings): number => settings.minLeadMin + PAYMENT_LINK_MINUTES;

/** Un pago acreditado cuando faltan menos de estos minutos (o ya pasó la hora) pide atención inmediata del local. */
export const IMMINENT_MINUTES = 15;

/** Nota que se antepone a un programado cuyo pago se acreditó con la hora ya vencida o inminente. */
export const URGENT_NOTE = "ATENCIÓN INMEDIATA: pago acreditado con la hora programada vencida o por vencer";

/** ¿La hora programada ya pasó o está por pasar (menos de `IMMINENT_MINUTES`)? */
export const isImminentOrPast = (scheduledFor: string, nowMs: number): boolean => Date.parse(scheduledFor) - nowMs < IMMINENT_MINUTES * MINUTE_MS;

/**
 * Error de «la columna scheduled_for no existe» (la migración 0036 todavía no se aplicó): permite que lo inmediato siga
 * funcionando si se despliega antes que la migración. Cubre el mensaje de SQLite/D1 y el del motor de datos de la app.
 */
export function isMissingScheduledColumn(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : (error as { message?: unknown } | null)?.message;
  return typeof message === "string" && /scheduled_for/i.test(message) && /(no such column|columna desconocida|unknown column|42703|does not exist)/i.test(message);
}
