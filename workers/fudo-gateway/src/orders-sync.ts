import { claimOrder, loadMaps, markFailed, markSent, MAX_ATTEMPTS, type DbEnv } from "./db.ts";
import { createFudoOrder, FudoError, type FudoEnv } from "./fudo.ts";
import { buildFudoOrder } from "./payload.ts";

export interface OrdersEnv extends FudoEnv, DbEnv {
  /** "true" activa el envío de pedidos delivery a Fudo. Ausente o cualquier otro valor = apagado. */
  ENABLE_ORDERS?: string;
  /** Con ENABLE_ORDERS apagado, deja pasar ÚNICAMENTE el pedido con este id (prueba controlada). */
  ORDERS_TEST_ID?: string;
}

export type SyncResult = "sent" | "skipped" | "failed" | "busy" | "disabled";

const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Falla cerrado: solo `"true"` exacto enciende el envío; si no, solo pasa el pedido de prueba. */
export function ordersAllowed(env: Pick<OrdersEnv, "ENABLE_ORDERS" | "ORDERS_TEST_ID">, orderId: string): boolean {
  if (env.ENABLE_ORDERS === "true") return true;
  const testId = env.ORDERS_TEST_ID?.trim();
  return Boolean(testId) && testId === orderId;
}

/** Pedidos que el cron intenta: con el interruptor apagado, ninguno salvo el de prueba (sin consultar la lista). */
export async function cronOrderIds(env: OrdersEnv, list: () => Promise<string[]>): Promise<string[]> {
  if (env.ENABLE_ORDERS === "true") return list();
  const testId = env.ORDERS_TEST_ID?.trim();
  return testId ? [testId] : [];
}

/** Manda un pedido a Fudo. Idempotente: un pedido ya enviado o tomado por otro proceso devuelve `busy`. */
export async function syncOrder(env: OrdersEnv, orderId: string): Promise<SyncResult> {
  if (!ordersAllowed(env, orderId)) return "disabled";
  const claimed = await claimOrder(env, orderId);
  if (!claimed) return "busy";

  let body;
  try {
    const built = buildFudoOrder(claimed.order, await loadMaps(env));
    if (!built.ok) {
      await markFailed(env, orderId, built.reason, true);
      return "skipped";
    }
    body = built.body;
  } catch (e) {
    // Todavía no se mandó nada a Fudo: el claim lo dejó `skipped`, hay que devolverlo a reintentable.
    await markFailed(env, orderId, errorMessage(e), claimed.attempts >= MAX_ATTEMPTS);
    return "failed";
  }

  let fudoId: number;
  try {
    fudoId = await createFudoOrder(env, body);
  } catch (e) {
    const uncertain = e instanceof FudoError && e.uncertain;
    const permanent = uncertain || (e instanceof FudoError && e.permanent);
    await markFailed(env, orderId, errorMessage(e), permanent || claimed.attempts >= MAX_ATTEMPTS, uncertain);
    return permanent ? "skipped" : "failed";
  }

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await markSent(env, orderId, fudoId);
      return "sent";
    } catch (e) {
      if (attempt === 2) console.error("[fudo.orders] Fudo creó el pedido pero no se pudo guardar", orderId, fudoId, errorMessage(e));
    }
  }
  // Queda `skipped` por el claim: no se reintenta, para no duplicar un pedido que Fudo ya tiene.
  return "skipped";
}
