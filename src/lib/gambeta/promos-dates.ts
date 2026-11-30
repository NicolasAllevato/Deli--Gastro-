/** Fechas y estado de las promos del sitio (puro, sin dependencias de servidor: lo usa también la pantalla). */
import { dayKeyAR, startOfDayKeyAR } from "../time-ar.ts";

/** ISO normalizado (UTC, ms) o null si no es una fecha válida. */
export function isoOrNull(v: unknown): string | null {
  const s = typeof v === "string" ? v.trim() : "";
  if (!s || Number.isNaN(Date.parse(s))) return null;
  return new Date(s).toISOString();
}

/** ISO → «YYYY-MM-DD» del día en Argentina; "" si no hay fecha. */
export const isoToDayKey = (iso: string | null): string => (isoOrNull(iso) ? dayKeyAR(iso as string) : "");
/** Día → comienzo (00:00 AR) en ISO. */
export const dayKeyToStartIso = (key: string): string | null => (/^\d{4}-\d{2}-\d{2}$/.test(key) ? startOfDayKeyAR(key).toISOString() : null);
/** Día → fin (23:59:59.999 AR) en ISO. */
export const dayKeyToEndIso = (key: string): string | null =>
  /^\d{4}-\d{2}-\d{2}$/.test(key) ? new Date(startOfDayKeyAR(key, 1).getTime() - 1).toISOString() : null;

export type PromoStatus = "inactiva" | "programada" | "vencida" | "vigente";

export function promoStatus(row: { active: boolean; startAt: string | null; endAt: string | null }, now: Date = new Date()): PromoStatus {
  if (!row.active) return "inactiva";
  const t = now.getTime();
  if (row.startAt && Date.parse(row.startAt) > t) return "programada";
  if (row.endAt && Date.parse(row.endAt) < t) return "vencida";
  return "vigente";
}
