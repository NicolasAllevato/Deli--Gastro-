import { rest, type DbEnv } from "./db.ts";
import type { FudoSale } from "./sales.ts";
import { hmacHex } from "./signature.ts";

/**
 * Estado de una venta vinculada (`orders.fudo_linked_sale_id`) → pedido de la app. Va por el mismo camino que el webhook
 * (POST firmado a `/api/integrations/fudo/status`), así se reusan los avisos al cliente, las devoluciones y las reversas
 * de `applyFudoStatus`. Nunca se escribe el estado por SQL.
 */

export type StatusEvent = "ORDER-REJECTED" | "ORDER-CONFIRMED" | "ORDER-READY-TO-DELIVER" | "ORDER-DELIVERY-SENT" | "ORDER-CLOSED";

/** Misma tabla que `STATUS_BY_EVENT` de `src/lib/fudo/status.ts`. */
const TARGET: Record<StatusEvent, string> = {
  "ORDER-REJECTED": "Cancelado",
  "ORDER-CONFIRMED": "En Preparación",
  "ORDER-READY-TO-DELIVER": "En Camino",
  "ORDER-DELIVERY-SENT": "En Camino",
  "ORDER-CLOSED": "Finalizados",
};
const FLOW = ["Recibidos", "En Preparación", "En Camino", "Finalizados"];

const EVENT_BY_SALE_STATE: Record<string, StatusEvent> = {
  CANCELED: "ORDER-REJECTED",
  "PAYMENT-PROCESS": "ORDER-CONFIRMED",
  "READY-TO-DELIVER": "ORDER-READY-TO-DELIVER",
  "DELIVERY-SENT": "ORDER-DELIVERY-SENT",
  CLOSED: "ORDER-CLOSED",
};

export interface LinkedOrder {
  id: string;
  status: string;
  picked_up_at: string | null;
  fudo_linked_sale_id: number;
  fulfillment?: string | null;
}

/** Misma constancia que `CLOSED_IN_FUDO_EVENT` de `src/lib/fudo/status.ts`. */
const CLOSED_IN_FUDO_EVENT = "fudo_cerrado";

/** Solo avanza: mismas reglas que `fudoTransition` de la app (de un estado final no se sale). */
function advances(from: string, to: string): boolean {
  if (from === "Finalizados" || from === "Cancelado") return false;
  return to === "Cancelado" || FLOW.indexOf(to) > FLOW.indexOf(from);
}

/**
 * Eventos que faltan aplicar: uno por pedido vinculado, solo si cambiaría algo (así no se reenvía en cada corrida).
 * - CLOSED en un delivery: la app no lo finaliza (se entrega en la app), solo deja la constancia `fudo_cerrado`; se envía una vez (`closedSeen`).
 * - CANCELED también alcanza a un pedido ya «Finalizados» (la app revierte los puntos ganados); es la única salida de ese estado.
 */
export function statusEventsToForward(
  sales: readonly FudoSale[],
  linked: readonly LinkedOrder[],
  closedSeen: ReadonlySet<string> = new Set(),
): Array<{ orderId: string; event: StatusEvent }> {
  const stateBySale = new Map(sales.map((s) => [s.id, s.saleState]));
  const out: Array<{ orderId: string; event: StatusEvent }> = [];
  for (const order of linked) {
    const event = EVENT_BY_SALE_STATE[stateBySale.get(order.fudo_linked_sale_id) ?? ""];
    if (!event) continue;
    const open = order.status !== "Finalizados" && order.status !== "Cancelado";
    if (event === "ORDER-CLOSED" && order.fulfillment !== "pickup") {
      if (open && !closedSeen.has(order.id)) out.push({ orderId: order.id, event });
      continue;
    }
    const marksDeparture = event === "ORDER-DELIVERY-SENT" && order.status === "En Camino" && !order.picked_up_at;
    const annulledAfterDelivery = event === "ORDER-REJECTED" && order.status === "Finalizados";
    if (advances(order.status, TARGET[event]) || marksDeparture || annulledAfterDelivery) out.push({ orderId: order.id, event });
  }
  return out;
}

export interface AppNotifyEnv {
  APP_URL?: string;
  FUDO_GATEWAY_SECRET?: string;
}

const ID_BATCH = 80;
/** Tope por corrida: cada aviso es un subrequest del Worker. */
const MAX_FORWARDS_PER_RUN = 20;

/** Lleva a la app el estado de las ventas vinculadas. Un fallo se registra y la próxima corrida lo reintenta. Devuelve cuántos se aplicaron. */
export async function forwardLinkedStatuses(env: DbEnv & AppNotifyEnv, sales: readonly FudoSale[], fetchImpl: typeof fetch = fetch): Promise<number> {
  const base = (env.APP_URL ?? "").trim().replace(/\/+$/, "");
  if (!base || !env.FUDO_GATEWAY_SECRET) return 0;
  const stateOf = new Map(sales.map((s) => [s.id, s.saleState]));
  const ids = sales.filter((s) => s.saleType === "DELIVERY" && s.saleState in EVENT_BY_SALE_STATE).map((s) => s.id);
  const linked: LinkedOrder[] = [];
  for (let i = 0; i < ids.length; i += ID_BATCH) {
    linked.push(...(await rest<LinkedOrder[]>(env, `orders?fudo_linked_sale_id=in.(${ids.slice(i, i + ID_BATCH).join(",")})&select=id,status,picked_up_at,fudo_linked_sale_id,fulfillment`)));
  }
  const closedIds = linked.filter((o) => stateOf.get(o.fudo_linked_sale_id) === "CLOSED").map((o) => o.id);
  const closedSeen = new Set<string>();
  for (let i = 0; i < closedIds.length; i += ID_BATCH) {
    const rows = await rest<Array<{ order_id: string }>>(env, `order_events?order_id=in.(${closedIds.slice(i, i + ID_BATCH).join(",")})&event=eq.${CLOSED_IN_FUDO_EVENT}&select=order_id`);
    for (const r of rows) closedSeen.add(r.order_id);
  }
  let applied = 0;
  for (const { orderId, event } of statusEventsToForward(sales, linked, closedSeen).slice(0, MAX_FORWARDS_PER_RUN)) {
    try {
      const body = JSON.stringify({ event, orderId });
      const res = await fetchImpl(`${base}/api/integrations/fudo/status`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-gateway-signature": await hmacHex(body, env.FUDO_GATEWAY_SECRET) },
        body,
      });
      if (res.ok) applied++;
      else console.error("[sales-sync] estado de venta vinculada", orderId, event, res.status);
    } catch (e) {
      console.error("[sales-sync] estado de venta vinculada", orderId, event, e instanceof Error ? e.message : e);
    }
  }
  return applied;
}
