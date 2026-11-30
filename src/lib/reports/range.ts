/** Argentina está en UTC-3 todo el año (sin horario de verano). */
const OFFSET_MS = 3 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export type RangeKey = "today" | "yesterday" | "last_7_days" | "last_30_days" | "this_month" | "last_month";

export const RANGE_KEYS: readonly RangeKey[] = [
  "today", "yesterday", "last_7_days", "last_30_days", "this_month", "last_month",
];

export const RANGE_LABELS: Record<RangeKey, string> = {
  today: "Hoy",
  yesterday: "Ayer",
  last_7_days: "Últimos 7 días",
  last_30_days: "Últimos 30 días",
  this_month: "Este mes",
  last_month: "Mes pasado",
};

/** Período [from, to): `from` inclusive, `to` exclusivo, en ISO UTC. */
export interface Bounds {
  from: string;
  to: string;
}

const startOfLocalDay = (ms: number) => Math.floor((ms - OFFSET_MS) / DAY_MS) * DAY_MS + OFFSET_MS;

function startOfLocalMonth(ms: number, monthsFromNow: number): number {
  const local = new Date(ms - OFFSET_MS);
  return Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + monthsFromNow, 1) + OFFSET_MS;
}

const iso = (ms: number) => new Date(ms).toISOString();

/** Límites de un período calculados con el día y el mes de Buenos Aires. */
export function rangeBounds(range: RangeKey, now: Date = new Date()): Bounds {
  const ms = now.getTime();
  const today = startOfLocalDay(ms);

  switch (range) {
    case "today":
      return { from: iso(today), to: iso(today + DAY_MS) };
    case "yesterday":
      return { from: iso(today - DAY_MS), to: iso(today) };
    case "last_7_days":
      return { from: iso(today - 6 * DAY_MS), to: iso(today + DAY_MS) };
    case "last_30_days":
      return { from: iso(today - 29 * DAY_MS), to: iso(today + DAY_MS) };
    case "this_month":
      return { from: iso(startOfLocalMonth(ms, 0)), to: iso(startOfLocalMonth(ms, 1)) };
    case "last_month":
      return { from: iso(startOfLocalMonth(ms, -1)), to: iso(startOfLocalMonth(ms, 0)) };
  }
}

/**
 * Período anterior comparable. Compara el mismo tramo ya transcurrido: si hoy es martes a las 12, "hoy" se
 * compara con el lunes hasta las 12; "este mes" con el mismo avance del mes pasado.
 */
export function previousBounds(range: RangeKey, now: Date = new Date()): Bounds {
  const current = rangeBounds(range, now);
  const from = new Date(current.from).getTime();
  const to = new Date(current.to).getTime();
  const elapsed = Math.max(0, Math.min(to, now.getTime()) - from);
  const ms = now.getTime();
  const today = startOfLocalDay(ms);

  const prevFrom = ((): number => {
    switch (range) {
      case "today": return today - DAY_MS;
      case "yesterday": return today - 2 * DAY_MS;
      case "last_7_days": return from - 7 * DAY_MS;
      case "last_30_days": return from - 30 * DAY_MS;
      case "this_month": return startOfLocalMonth(ms, -1);
      case "last_month": return startOfLocalMonth(ms, -2);
    }
  })();
  // Un mes cerrado se compara con el mes anterior completo (puede tener otra cantidad de días).
  if (range === "last_month") return { from: iso(prevFrom), to: iso(from) };
  return { from: iso(prevFrom), to: iso(Math.min(prevFrom + elapsed, from)) };
}

/** Días (redondeados hacia arriba, mínimo 1) transcurridos del período hasta ahora. */
export function elapsedDays(bounds: Bounds, now: Date = new Date()): number {
  const from = new Date(bounds.from).getTime();
  const to = Math.min(new Date(bounds.to).getTime(), now.getTime());
  return Math.max(1, Math.ceil((to - from) / DAY_MS));
}

/** Fecha local (AAAA-MM-DD) de un instante, para agrupar por día. */
export function localDateKey(isoDate: string): string {
  return new Date(new Date(isoDate).getTime() - OFFSET_MS).toISOString().slice(0, 10);
}

export function inBounds(isoDate: string, bounds: Bounds): boolean {
  const t = new Date(isoDate).getTime();
  return t >= new Date(bounds.from).getTime() && t < new Date(bounds.to).getTime();
}
