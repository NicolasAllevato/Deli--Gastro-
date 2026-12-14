import type { createAdminClient } from "@/utils/db/admin";
import { loadAgentSettings, type AgentSettings } from "@/lib/agent/settings";
import { isDemoMode } from "@/lib/demo/mode";
import { closedForNow, closedHoursMessage } from "@/lib/scheduling";

type Db = ReturnType<typeof createAdminClient>;

export const CLOSED_HOURS = "closed_hours";

export interface ClosedHoursRejection {
  error: string;
  code: typeof CLOSED_HOURS;
}

/**
 * ¿El portal debe tratar el local como cerrado por horario? La pausa manual tiene prioridad (la rechaza `priceOrder` con
 * su propio código). El E2E corre contra el modo demo con el horario de ejemplo: `E2E_SIN_HORARIO` lo hace independiente de la hora real.
 */
export function portalClosedByHours(settings: Pick<AgentSettings, "paused" | "hours">, now: Date): boolean {
  if (isDemoMode() && process.env.E2E_SIN_HORARIO === "1") return false;
  return !settings.paused && closedForNow(now, settings.hours);
}

/**
 * Pedido inmediato del portal con el local cerrado por horario. Solo lo usan las rutas que arman el pedido o abren el
 * pago: `placeOrder` no lo mira porque un pago ya cobrado que se acredita después del cierre tiene que crear el pedido.
 */
export async function closedHoursRejection(db: Db, now: Date = new Date()): Promise<ClosedHoursRejection | null> {
  const settings = await loadAgentSettings(db);
  if (!portalClosedByHours(settings, now)) return null;
  return { error: closedHoursMessage(settings.hours), code: CLOSED_HOURS };
}
