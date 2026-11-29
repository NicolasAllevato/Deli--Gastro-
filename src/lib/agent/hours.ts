const DEFAULT_TIME_ZONE = "America/Argentina/Buenos_Aires";
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

const toMinutes = (hhmm: string): number | null => {
  const match = TIME.exec(hhmm);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};

function localMinutes(now: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false })
    .formatToParts(now);
  const hour = Number(parts.find((p) => p.type === "hour")?.value) % 24;
  const minute = Number(parts.find((p) => p.type === "minute")?.value);
  return hour * 60 + minute;
}

const WEEKDAY_INDEX: Readonly<Record<string, number>> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** Día de la semana local (0 = domingo). */
function localWeekday(now: Date, timeZone: string): number {
  const name = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" }).format(now);
  return WEEKDAY_INDEX[name] ?? 0;
}

/** Todos los días de la semana (0 = domingo … 6 = sábado). */
export const ALL_DAYS: readonly number[] = [0, 1, 2, 3, 4, 5, 6];

/** Clave de `global_config` con los días de apertura. */
export const OPEN_DAYS_KEY = "dias_abierto";

/** Días de apertura desde un valor de config (array o JSON de array). Falta o inválido => todos los días. */
export function parseOpenDays(value: unknown): number[] {
  let raw = value;
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return [...ALL_DAYS];
    }
  }
  if (!Array.isArray(raw) || raw.length === 0) return [...ALL_DAYS];
  if (!raw.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) return [...ALL_DAYS];
  return [...new Set(raw as number[])].sort((a, b) => a - b);
}

const DAY_NAMES = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"] as const;
const PLURAL_END: ReadonlySet<number> = new Set([0, 6]);

const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * Los días en español: «Todos los días», «Martes a domingos», «Lunes a viernes», «Lunes, miércoles y viernes».
 * La semana es circular: sábado, domingo y lunes → «Sábado a lunes».
 */
export function describeOpenDays(days: readonly number[]): string {
  const set = new Set(parseOpenDays([...days]));
  if (set.size === 7) return "Todos los días";
  const starts = [...set].filter((d) => !set.has((d + 6) % 7));
  if (starts.length === 1) {
    const first = starts[0];
    let last = first;
    while (set.has((last + 1) % 7)) last = (last + 1) % 7;
    if (set.size === 1) return capitalize(DAY_NAMES[first]);
    const end = DAY_NAMES[last] + (PLURAL_END.has(last) ? "s" : "");
    if (set.size === 2) return `${capitalize(DAY_NAMES[first])} y ${DAY_NAMES[last]}`;
    return `${capitalize(DAY_NAMES[first])} a ${end}`;
  }
  // Orden de lunes a domingo para listar.
  const names = [1, 2, 3, 4, 5, 6, 0].filter((d) => set.has(d)).map((d) => DAY_NAMES[d]);
  const last = names.pop() as string;
  return capitalize(`${names.join(", ")} y ${last}`);
}

/**
 * ¿Está abierto el local ahora? Admite horarios que cruzan la medianoche (18:00–02:00).
 * Si el horario configurado no es válido no se bloquea nada: se considera abierto.
 * Con `days` (0 = domingo) solo cuenta los días de apertura; la franja después de medianoche pertenece al día anterior.
 */
export function isOpenNow(
  open: string,
  close: string,
  now: Date = new Date(),
  timeZone = DEFAULT_TIME_ZONE,
  days?: readonly number[],
): boolean {
  const from = toMinutes(open);
  const to = toMinutes(close);
  if (from === null || to === null || from === to) return true;

  const current = localMinutes(now, timeZone);
  const today = localWeekday(now, timeZone);
  const openDay = (day: number) => days === undefined || days.includes(day);
  if (from < to) return openDay(today) && current >= from && current < to;
  if (current >= from) return openDay(today);
  return current < to && openDay((today + 6) % 7);
}

/** «Martes a domingos de 12:00 a 23:30» (para decirlo en una respuesta). */
export function describeSchedule(hours: { open: string; close: string; days?: readonly number[] }): string {
  return `${describeOpenDays(hours.days ?? ALL_DAYS)} de ${hours.open} a ${hours.close}`;
}

/** Igual que `describeSchedule` pero para mitad de oración: «martes a domingos de 12:00 a 23:30». */
export function describeScheduleInline(hours: { open: string; close: string; days?: readonly number[] }): string {
  const text = describeSchedule(hours);
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/** ¿Hoy es un día de apertura? Sirve para decir «hoy no abrimos» en vez de solo «cerrado». */
export function isOpenDayToday(days: readonly number[], now: Date = new Date(), timeZone = DEFAULT_TIME_ZONE): boolean {
  return days.includes(localWeekday(now, timeZone));
}
