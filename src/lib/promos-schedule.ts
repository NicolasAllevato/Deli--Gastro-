import { z } from "zod";

/**
 * Programación de las promos que vienen de Fudo (ver `isFudoPromo`). Se guarda en `global_config.promos_programacion`
 * y la leen la app y el Worker del bot: por eso este módulo es puro (sin Next, sin base) y lo importan los dos.
 *
 * Una sola regla para «¿esta promo se muestra ahora en el canal X?»:
 *  - con programación guardada para el producto, manda ella (activa, días, ventana horaria y canal);
 *  - sin programación guardada, se usa la heurística por nombre (días mencionados, ALMUERZO/CENA, señas y adicionales).
 * Precio y estado activo del producto vienen siempre de Fudo: acá no se editan.
 */
export const PROMO_SCHEDULE_KEY = "promos_programacion";
/** Horarios de desayuno y merienda que comparten las promos (`global_config`). */
export const PROMO_SLOTS_KEY = "promos_franjas";
export const PROMO_SLOTS = ["desayuno", "merienda"] as const;
export type PromoSlot = (typeof PROMO_SLOTS)[number];
export const PROMO_SLOT_LABELS: Readonly<Record<PromoSlot, string>> = { desayuno: "Desayuno", merienda: "Merienda" };
export const MAX_SCHEDULED_PROMOS = 200;
export const MAX_PROMO_DESCRIPTION = 160;
export const PROMO_TZ = "America/Argentina/Buenos_Aires";

export type PromoChannel = "portal" | "bot";

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Horario inválido (HH:MM)");

const slotHoursSchema = z
  .object({ desde: hhmm, hasta: hhmm })
  .refine((h) => h.desde !== h.hasta, "El horario tiene que empezar y terminar a horas distintas");

/** Para validar lo que se guarda (PATCH /api/config). null = sin horario cargado. */
export const promoSlotsSchema = z.object({ desayuno: slotHoursSchema.nullable(), merienda: slotHoursSchema.nullable() });
export type PromoSlots = z.infer<typeof promoSlotsSchema>;
type TimeWindow = z.infer<typeof slotHoursSchema>;

export const promoScheduleEntrySchema = z.object({
  activa: z.boolean(),
  /** 0 = domingo … 6 = sábado. Vacío = todos los días. */
  dias: z.array(z.number().int().min(0).max(6)).max(7),
  /** Inicio de la ventana (inclusive), hora de Buenos Aires. null = sin límite. */
  desde: hhmm.nullable(),
  /** Fin de la ventana (exclusive). null = sin límite. Si es menor que `desde`, la ventana cruza la medianoche. */
  hasta: hhmm.nullable(),
  /** Franjas en las que vale. Con alguna elegida, manda el horario de la franja y no `desde`/`hasta`. */
  franjas: z.array(z.enum(PROMO_SLOTS)).max(PROMO_SLOTS.length).optional(),
  portal: z.boolean(),
  bot: z.boolean(),
  descripcion: z.string().trim().max(MAX_PROMO_DESCRIPTION).optional(),
});

export type PromoScheduleEntry = z.infer<typeof promoScheduleEntrySchema>;
/** Entrada lista para evaluar: `ventanas` son los horarios de sus franjas (los completa `promoScheduleFromConfig`). */
export type ResolvedPromoEntry = PromoScheduleEntry & { ventanas?: readonly TimeWindow[] };
export type PromoSchedule = Record<string, ResolvedPromoEntry>;

const uuidSchema = z.string().uuid();

/** Para validar lo que se guarda (PATCH /api/config): estricto. */
export const promoScheduleSchema = z
  .record(uuidSchema, promoScheduleEntrySchema)
  .refine((r) => Object.keys(r).length <= MAX_SCHEDULED_PROMOS, `Hasta ${MAX_SCHEDULED_PROMOS} promos programadas`);

/** Lee lo guardado descartando las entradas inválidas: una mala no tumba a las demás. */
export function parsePromoSchedule(raw: unknown): PromoSchedule {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return {};
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: PromoSchedule = {};
  for (const [id, entry] of Object.entries(value).slice(0, MAX_SCHEDULED_PROMOS)) {
    if (!uuidSchema.safeParse(id).success) continue;
    const parsed = promoScheduleEntrySchema.safeParse(entry);
    if (parsed.success) out[id] = parsed.data;
  }
  return out;
}

/** Lee los horarios guardados; lo que falte o esté mal queda en null sin afectar a la otra franja. */
export function parsePromoSlots(raw: unknown): PromoSlots {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      value = null;
    }
  }
  const source = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const read = (slot: PromoSlot): TimeWindow | null => slotHoursSchema.safeParse(source[slot]).data ?? null;
  return { desayuno: read("desayuno"), merienda: read("merienda") };
}

/** Programación de `global_config` con los horarios de las franjas ya aplicados: es la que evalúan portal, pedidos y bot. */
export function promoScheduleFromConfig(config: Readonly<Record<string, unknown>>): PromoSchedule {
  const slots = parsePromoSlots(config[PROMO_SLOTS_KEY]);
  return Object.fromEntries(
    Object.entries(parsePromoSchedule(config[PROMO_SCHEDULE_KEY])).map(([id, entry]) => [
      id,
      entry.franjas?.length ? { ...entry, ventanas: entry.franjas.flatMap((f) => slots[f] ?? []) } : entry,
    ]),
  );
}

/** Franjas elegidas en alguna promo que todavía no tienen horario: esas promos no se mostrarían nunca. */
export function slotsWithoutHours(schedule: PromoSchedule, slots: PromoSlots): PromoSlot[] {
  return PROMO_SLOTS.filter((f) => slots[f] === null && Object.values(schedule).some((e) => e.franjas?.includes(f)));
}

// ---------------------------------------------------------------- hora de Buenos Aires

const WEEKDAY: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Día (0 = domingo) y hora/minutos en Buenos Aires: el local trabaja en esa hora, no en UTC. */
export function argentinaClock(now: Date): { weekday: number; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: PROMO_TZ, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value;
  return {
    weekday: WEEKDAY[get("weekday") ?? "Sun"] ?? 0,
    hour: Number(get("hour") ?? "0") % 24,
    minute: Number(get("minute") ?? "0") % 60,
  };
}

const toMinutes = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

// ---------------------------------------------------------------- heurística por nombre

export const fold = (s: string): string => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

const DAYS: readonly string[] = ["domingo", "lunes", "martes", "miercoles", "jueves", "viernes", "sabado"];

/** Días que nombra el texto (ya normalizado). "Lunes a jueves" = rango; "finde"/"fin de semana" = viernes a domingo. */
export function daysMentioned(folded: string): Set<number> {
  const days = new Set<number>();
  const re = /\b(domingo|lunes|martes|miercoles|jueves|viernes|sabado)s?\b(?:\s+(?:a|al)\s+\b(domingo|lunes|martes|miercoles|jueves|viernes|sabado)s?\b)?/g;
  for (const m of folded.matchAll(re)) {
    const from = DAYS.indexOf(m[1]);
    if (!m[2]) {
      days.add(from);
      continue;
    }
    const to = DAYS.indexOf(m[2]);
    for (let d = from; ; d = (d + 1) % 7) {
      days.add(d);
      if (d === to) break;
    }
  }
  if (/\bfinde\b|\bfin de semana\b/.test(folded)) [5, 6, 0].forEach((d) => days.add(d));
  return days;
}

/** Nombres que nunca son una promo para ofrecer (señas de eventos, adicionales). */
const EXCLUDED = /\bsena\b|\bsena evento\b|\badicional/;

/** La categoría de Fudo que reúne las promos: «Promos» / «Promo», sin tildes ni mayúsculas. */
export const isPromoCategory = (category: string | null | undefined): boolean => /^promos?$/.test(fold(category ?? "").trim());

/**
 * ¿Es una promo de Fudo? Las de la categoría «Promos» y las que empiezan con «Promo» en otra (las de Cafetería). Un
 * «Jugo (Adicional Promo)» no lo es: es un extra.
 */
export const isFudoPromo = (product: { name: string; category: string | null | undefined }): boolean =>
  isPromoCategory(product.category) || /^promos?\b/.test(fold(product.name).trim());

/** Heurística actual: días nombrados, ALMUERZO solo antes de las 16, CENA desde las 18, sin señas ni adicionales. */
export function heuristicShownNow(name: string, now: Date): boolean {
  const { weekday, hour } = argentinaClock(now);
  const folded = fold(name);
  if (EXCLUDED.test(folded)) return false;
  const days = daysMentioned(folded);
  if (days.size > 0 && !days.has(weekday)) return false;
  if (/\balmuerzo/.test(folded) && hour >= 16) return false;
  if (/\bcena\b/.test(folded) && hour < 18) return false;
  return true;
}

/** Valores que sugiere la heurística para precargar el editor al empezar a programar una promo. */
export function heuristicDefaults(name: string): PromoScheduleEntry {
  const folded = fold(name);
  return {
    activa: !EXCLUDED.test(folded),
    dias: [...daysMentioned(folded)].sort((a, b) => a - b),
    desde: /\bcena\b/.test(folded) ? "18:00" : null,
    hasta: /\balmuerzo/.test(folded) ? "16:00" : null,
    portal: true,
    bot: true,
  };
}

/** Pone o saca una promo de una franja; si no tenía programación, parte de la que sugiere su nombre. */
export function toggleSlot(schedule: PromoSchedule, product: { id: string; name: string }, slot: PromoSlot): PromoSchedule {
  const entry = schedule[product.id] ?? heuristicDefaults(product.name);
  const chosen = entry.franjas ?? [];
  const franjas = PROMO_SLOTS.filter((f) => (f === slot ? !chosen.includes(f) : chosen.includes(f)));
  return { ...schedule, [product.id]: { ...entry, franjas } };
}

// ---------------------------------------------------------------- regla única

/**
 * ¿Estamos dentro de los días y la ventana de la entrada? Con ventana que cruza la medianoche (ej. 20:00–01:00) la
 * madrugada pertenece al día en que arrancó: a las 00:30 del sábado vale el día «viernes».
 */
export function scheduleAllowsNow(entry: Pick<ResolvedPromoEntry, "dias" | "desde" | "hasta" | "franjas" | "ventanas">, now: Date): boolean {
  if (entry.franjas?.length) return (entry.ventanas ?? []).some((v) => scheduleAllowsNow({ dias: entry.dias, ...v }, now));
  const { weekday, hour, minute } = argentinaClock(now);
  const minutes = hour * 60 + minute;
  const from = entry.desde ? toMinutes(entry.desde) : null;
  const to = entry.hasta ? toMinutes(entry.hasta) : null;

  let day = weekday;
  let inWindow = true;
  if (from !== null && to !== null && from !== to) {
    if (from < to) {
      inWindow = minutes >= from && minutes < to;
    } else {
      inWindow = minutes >= from || minutes < to;
      if (minutes < to) day = (weekday + 6) % 7;
    }
  } else if (from !== null && to === null) {
    inWindow = minutes >= from;
  } else if (from === null && to !== null) {
    inWindow = minutes < to;
  }
  if (!inWindow) return false;
  return entry.dias.length === 0 || entry.dias.includes(day);
}

/**
 * Regla única: ¿esta promo de Fudo se muestra ahora en el canal? Quien llama ya descartó los productos inactivos
 * en Fudo (nunca se muestran, haya o no programación).
 */
export function promoShownNow(product: { id: string; name: string }, schedule: PromoSchedule, channel: PromoChannel, now: Date): boolean {
  const entry = schedule[product.id];
  if (!entry) return heuristicShownNow(product.name, now);
  if (!entry.activa || !entry[channel]) return false;
  return scheduleAllowsNow(entry, now);
}

/** Promo atada a un turno por su nombre. */
const MEAL_SLOT = /\balmuerzo|\bcena\b/;

/**
 * ¿Es una promo de todos los días y a toda hora? Con el local cerrado el bot ofrece solo estas: las de un día o de un
 * turno (ALMUERZO, CENA) pueden no valer cuando el cliente vuelva a pedir.
 */
export function isEveryDayPromo(product: { id: string; name: string }, schedule: PromoSchedule, channel: PromoChannel): boolean {
  const entry = schedule[product.id];
  if (!entry) {
    const folded = fold(product.name);
    return !EXCLUDED.test(folded) && !MEAL_SLOT.test(folded) && daysMentioned(folded).size === 0;
  }
  return entry.activa && entry[channel] && entry.dias.length === 0 && entry.desde === null && entry.hasta === null && !entry.franjas?.length;
}

/** Descripción programada (si hay) o la del producto. */
export function promoDescription(productId: string, productDescription: string | null | undefined, schedule: PromoSchedule): string | null {
  return schedule[productId]?.descripcion?.trim() || productDescription?.trim() || null;
}

// ---------------------------------------------------------------- disponibilidad para el sitio

/** Campo `availability` del PUT /promotions/:id del sitio. null = siempre; días 0 = domingo; `to` exclusivo; hora de Buenos Aires. */
export interface SiteAvailability {
  enabled: boolean;
  /** Vacío = todos los días. */
  days: number[];
  /** Vacío = todo el día. */
  windows: Array<{ from: string | null; to: string | null }>;
}

type AvailabilityWindow = SiteAvailability["windows"][number];

const DISABLED: SiteAvailability = { enabled: false, days: [], windows: [] };

type WindowKind = AvailabilityWindow | "all" | "never";

/**
 * Una ventana de la app en el contrato del sitio. Con `desde` y `hasta` distintos va tal cual, aunque `hasta` sea menor
 * (cruza la medianoche y la madrugada cuenta como el día en que empezó, igual que en la app). `hasta` «00:00» es fin de día
 * (to null); sin `desde` esa ventana no admite ninguna hora, como en `scheduleAllowsNow`.
 */
function siteWindow(desde: string | null, hasta: string | null): WindowKind {
  if ((desde === null && hasta === null) || desde === hasta) return "all";
  if (hasta === "00:00") return desde === null ? "never" : { from: desde, to: null };
  return { from: desde, to: hasta };
}

function build(days: readonly number[], windows: readonly WindowKind[]): SiteAvailability | null {
  const uniqueDays = [...new Set(days)].sort((a, b) => a - b);
  const allDays = uniqueDays.length === 0 || uniqueDays.length === 7;
  const allDay = windows.some((w) => w === "all");
  const real = windows.filter((w): w is AvailabilityWindow => typeof w === "object");
  if (!allDay && real.length === 0) return DISABLED;
  if (allDays && allDay) return null;
  return { enabled: true, days: allDays ? [] : uniqueDays, windows: allDay ? [] : real };
}

/** La misma regla de `promoShownNow` para el canal «bot» (el que toma los pedidos del sitio), expresada como `availability`. */
export function promoAvailability(product: { id: string; name: string }, schedule: PromoSchedule): SiteAvailability | null {
  const entry = schedule[product.id];
  if (!entry) {
    const folded = fold(product.name);
    if (EXCLUDED.test(folded)) return DISABLED;
    const almuerzo = /\balmuerzo/.test(folded);
    const cena = /\bcena\b/.test(folded);
    if (almuerzo && cena) return DISABLED;
    return build([...daysMentioned(folded)], [almuerzo ? { from: null, to: "16:00" } : cena ? { from: "18:00", to: null } : "all"]);
  }
  if (!entry.activa || !entry.bot) return DISABLED;
  if (entry.franjas?.length) {
    if (!entry.ventanas?.length) return DISABLED;
    return build(entry.dias, entry.ventanas.map((v) => siteWindow(v.desde, v.hasta)));
  }
  return build(entry.dias, [siteWindow(entry.desde, entry.hasta)]);
}

/** Forma canónica para comparar: lo que el sitio guarda y lo que la app calcula pueden diferir en forma y no en significado. */
function canonicalAvailability(a: SiteAvailability | null): SiteAvailability | null {
  if (a === null) return null;
  if (!a.enabled) return DISABLED;
  return build(a.days, a.windows.length === 0 ? ["all"] : [...a.windows].sort((x, y) => `${x.from}|${x.to}`.localeCompare(`${y.from}|${y.to}`)));
}

export function sameAvailability(a: SiteAvailability | null, b: SiteAvailability | null): boolean {
  return JSON.stringify(canonicalAvailability(a)) === JSON.stringify(canonicalAvailability(b));
}

const availabilityShape = z.object({
  enabled: z.boolean(),
  days: z.array(z.number().int().min(0).max(6)).default([]),
  windows: z.array(z.object({ from: z.string().nullable(), to: z.string().nullable() })).default([]),
});

/** Lee el `availability` que devuelve el sitio: undefined = no es un valor válido (se vuelve a publicar el de la app). */
export function parseSiteAvailability(raw: unknown): SiteAvailability | null | undefined {
  if (raw === null) return null;
  const parsed = availabilityShape.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

/** Texto corto para la vista previa de la publicación. */
export function describeAvailability(a: SiteAvailability | null): string {
  if (a === null) return "siempre disponible";
  if (!a.enabled) return "no disponible en el sitio";
  const names = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
  const days = a.days.length > 0 ? a.days.map((d) => names[d]).join(", ") : "todos los días";
  const hours = a.windows.map((w) => `${w.from ?? "apertura"}–${w.to ?? "cierre"}`).join(" y ");
  return hours ? `${days}, ${hours}` : days;
}
