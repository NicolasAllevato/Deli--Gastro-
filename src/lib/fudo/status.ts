import type { createAdminClient } from "@/utils/db/admin";
import type { Database, OrderStatus } from "@/types/database";
import { stagePatch, type StagePatch } from "@/lib/tracking";
import { awardPointsForFudoSale, awardPointsForOrder, reverseEarnedPoints } from "@/lib/orders-server";
import { autoAssignFields } from "@/lib/courier-assign-server";
import { cancelOrderBySystem, settleCancellation } from "@/lib/orders-create";
import { isPickupOrder } from "@/lib/fulfillment";
import { notifyOrderEvent, type OrderNotice } from "@/lib/whatsapp/notify";

type Db = ReturnType<typeof createAdminClient>;
type OrderRow = Database["public"]["Tables"]["orders"]["Row"];

export const FUDO_EVENTS = [
  "ORDER-REJECTED",
  "ORDER-CONFIRMED",
  "ORDER-READY-TO-DELIVER",
  "ORDER-DELIVERY-SENT",
  "ORDER-CLOSED",
] as const;
export type FudoEvent = (typeof FUDO_EVENTS)[number];

/** Estado de Deli-Gastro al que lleva cada webhook de Fudo (ver docs/FUDO_INTEGRACION.md §3). */
export const STATUS_BY_EVENT: Record<FudoEvent, OrderStatus> = {
  "ORDER-REJECTED": "Cancelado",
  "ORDER-CONFIRMED": "En Preparación",
  "ORDER-READY-TO-DELIVER": "En Camino",
  "ORDER-DELIVERY-SENT": "En Camino",
  "ORDER-CLOSED": "Finalizados",
};

const ORDER: readonly OrderStatus[] = ["Recibidos", "En Preparación", "En Camino", "Finalizados"];

/**
 * Fudo puede saltear pasos (cerrar un pedido que nunca vimos confirmado) y los webhooks pueden
 * llegar repetidos o desordenados: solo se avanza, nunca se vuelve atrás ni se sale de un estado final.
 */
export function fudoTransition(from: OrderStatus, to: OrderStatus): boolean {
  if (from === "Finalizados" || from === "Cancelado") return false;
  if (to === "Cancelado") return true;
  return ORDER.indexOf(to) > ORDER.indexOf(from);
}

export interface FudoStatusInput {
  event: FudoEvent;
  orderId?: string;
  fudoOrderId?: number;
}

export type FudoStatusResult =
  | { applied: true; status: OrderStatus }
  | { applied: false; reason: "not_found" | "ignored" | "conflict" };

/**
 * El externalId (uuid del pedido) manda. El id numérico de `/orders` y el de una venta de la API pública son espacios
 * distintos: solo se busca entre los pedidos de la app (channel <> 'fudo'), cuyo fudo_order_id viene de `/orders`.
 */
async function findOrder(db: Db, input: FudoStatusInput): Promise<OrderRow | null> {
  if (input.orderId) {
    const { data } = await db.from("orders").select("*").eq("id", input.orderId).maybeSingle();
    if (data) return data;
  }
  if (input.fudoOrderId === undefined) return null;
  const { data } = await db.from("orders").select("*").eq("fudo_order_id", input.fudoOrderId).neq("channel", "fudo").maybeSingle();
  return data;
}

/** Constancia de que Fudo cerró la venta de un delivery de la app que todavía no se marcó entregado. */
export const CLOSED_IN_FUDO_EVENT = "fudo_cerrado";

async function hasEvent(db: Db, orderId: string, event: string): Promise<boolean> {
  const { data } = await db.from("order_events").select("id").eq("order_id", orderId).eq("event", event).limit(1);
  return (data ?? []).length > 0;
}

/** Aplica en Deli-Gastro un cambio de estado hecho en Fudo, con los mismos efectos que el tablero. */
export async function applyFudoStatus(db: Db, input: FudoStatusInput): Promise<FudoStatusResult> {
  const order = await findOrder(db, input);
  if (!order) return { applied: false, reason: "not_found" };

  const target = STATUS_BY_EVENT[input.event];
  // "Listo para entregar" y "salió" caen los dos en En Camino: el segundo solo marca la salida.
  if (input.event === "ORDER-DELIVERY-SENT" && order.status === "En Camino") {
    if (!order.picked_up_at) {
      await db.from("orders").update({ picked_up_at: new Date().toISOString() }).eq("id", order.id);
      await db.from("order_events").insert({ order_id: order.id, event: "picked_up", actor: "fudo" });
    }
    return { applied: true, status: order.status };
  }
  // El delivery de la app se da por entregado en la app (repartidor o tablero), no cuando Fudo cierra la venta: solo queda constancia.
  if (input.event === "ORDER-CLOSED" && order.channel !== "fudo" && !isPickupOrder(order)) {
    if (order.status !== "Finalizados" && order.status !== "Cancelado" && !(await hasEvent(db, order.id, CLOSED_IN_FUDO_EVENT))) {
      await db.from("order_events").insert({ order_id: order.id, event: CLOSED_IN_FUDO_EVENT, actor: "fudo", detail: input.event });
    }
    return { applied: false, reason: "ignored" };
  }

  // Única salida de «Finalizados»: la venta se anuló en Fudo después de entregarse. Se revierten los puntos ganados y el pago no se reembolsa solo.
  const annulledAfterDelivery = target === "Cancelado" && order.status === "Finalizados" && order.channel !== "fudo";
  if (!annulledAfterDelivery && !fudoTransition(order.status, target)) return { applied: false, reason: "ignored" };

  if (target === "Cancelado") {
    const cancelled = await cancelOrderBySystem(db, order.id, "fudo", { fromFinalized: annulledAfterDelivery });
    if (!cancelled) return { applied: false, reason: "conflict" };
    await settleCancellation(db, order.id, { autoRefund: !annulledAfterDelivery });
    if (order.channel === "fudo" || annulledAfterDelivery) await reverseEarnedPoints(db, order.id);
    await notifyOrderEvent(db, order.id, "Cancelado");
    return { applied: true, status: target };
  }

  // Al saltear pasos se completan las marcas de tiempo que faltan, para que el seguimiento no quede vacío.
  const patch: { status: OrderStatus; picked_up_at?: string; courier_name?: string; courier_user_id?: string } & StagePatch = { status: target };
  for (const step of ORDER.slice(ORDER.indexOf(order.status) + 1, ORDER.indexOf(target) + 1)) {
    Object.assign(patch, stagePatch(step));
  }
  if (input.event === "ORDER-DELIVERY-SENT" && !order.picked_up_at) patch.picked_up_at = new Date().toISOString();
  // Modo automático: el delivery que sale sin repartidor va al habilitado con menos carga, igual que desde el tablero.
  if (target === "En Camino") Object.assign(patch, await autoAssignFields(db, order));

  const { data, error } = await db.from("orders").update(patch).eq("id", order.id).eq("status", order.status).select().maybeSingle();
  if (error || !data) return { applied: false, reason: "conflict" };

  await db.from("order_events").insert({ order_id: data.id, event: target, actor: "fudo", detail: input.event });
  if (patch.courier_name) await db.from("order_events").insert({ order_id: data.id, event: "assigned", actor: "fudo", detail: patch.courier_name });
  await notifyOrderEvent(db, data.id, target as OrderNotice);
  if (target === "Finalizados" && data.channel === "fudo") {
    // Ventas cargadas directo en Fudo: suman solo a cuentas registradas con el teléfono verificado.
    await awardPointsForFudoSale(db, { ...data, total: Number(data.total) });
  } else if (target === "Finalizados") {
    await awardPointsForOrder(db, {
      id: data.id,
      client_id: data.client_id,
      total: Number(data.total),
      items_desc: data.items_desc,
      points_earned: data.points_earned,
    });
  }
  return { applied: true, status: target };
}
