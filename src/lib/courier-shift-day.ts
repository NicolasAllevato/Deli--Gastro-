/**
 * Día de trabajo de un repartidor. Sin imports: lo usan la app y el Worker de Fudo.
 * El día cambia a las 06:00, así un turno que sigue después de
 * medianoche conserva la habilitación.
 */

const ARGENTINA_OFFSET_HOURS = 3;
export const SHIFT_DAY_STARTS_AT_HOUR = 6;

/** Fecha `YYYY-MM-DD` del día de trabajo al que pertenece `now`. */
export function shiftDay(now: Date = new Date()): string {
  const shifted = now.getTime() - (ARGENTINA_OFFSET_HOURS + SHIFT_DAY_STARTS_AT_HOUR) * 3_600_000;
  return new Date(shifted).toISOString().slice(0, 10);
}

export type ShiftStatus = "pending" | "approved" | "rejected";

/** El único repartidor habilitado, o `null` si hay ninguno o más de uno. Compara por usuario: dos con el mismo nombre son dos. */
export function soleCourier<T extends { userId: string }>(approved: readonly T[]): T | null {
  const unique = [...new Map(approved.map((c) => [c.userId, c])).values()];
  return unique.length === 1 ? unique[0] : null;
}
