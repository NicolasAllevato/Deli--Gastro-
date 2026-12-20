// Sin imports a propósito: lo usan la app y el barrido de vinculaciones vencidas.

/** Días sin movimientos tras los cuales hay que volver a vincular el WhatsApp. */
export const RELINK_AFTER_DAYS = 180;

/**
 * El barrido que suelta la conversación espera 7 días más que el aviso de 180: así «te extrañamos» (que va a quien lleva más de 180 días y
 * necesita la conversación vinculada) llega antes de que la cuenta se desvincule.
 */
export const SWEEP_AFTER_DAYS = RELINK_AFTER_DAYS + 7;

const DAY_MS = 86_400_000;

/**
 * Continuidad de una vinculación: entre la vinculación, cada movimiento posterior y `now` no puede haber un hueco mayor a `maxDays`.
 * Un movimiento nuevo no tapa un hueco anterior (un número reasignado no hereda la cuenta). Un instante inválido cuenta como hueco.
 */
export function hasContinuity(verifiedMs: number, movementsMs: readonly number[], nowMs: number, maxDays: number): boolean {
  if (![verifiedMs, nowMs, ...movementsMs].every(Number.isFinite)) return false;
  const maxGap = maxDays * DAY_MS;
  const timeline = [verifiedMs, ...[...movementsMs].filter((m) => m > verifiedMs).sort((a, b) => a - b), nowMs];
  return timeline.every((at, i) => i === 0 || at - timeline[i - 1]! <= maxGap);
}
