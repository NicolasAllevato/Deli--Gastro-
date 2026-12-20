import type { ReportOrder } from "./analytics.ts";
import { inBounds, type Bounds } from "./range.ts";
import { formatDateTimeAR } from "../time-ar.ts";

export const ORDERS_CSV_HEADERS = ["Fecha", "Pedido", "Cliente", "Estado", "Canal", "Pago", "Total", "Envío", "Descuento"];

/** Filas del CSV de pedidos del período, de la más vieja a la más nueva. El total ya viene con el descuento aplicado. */
export function ordersCsvRows(orders: readonly ReportOrder[], clientNames: ReadonlyMap<string, string>, bounds: Bounds): Array<Array<string | number>> {
  return orders
    .filter((o) => inBounds(o.created_at, bounds))
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((o) => [
      formatDateTimeAR(o.created_at, { dateStyle: "short", timeStyle: "short" }),
      `#${o.id.slice(0, 8).toUpperCase()}`,
      (o.client_id && clientNames.get(o.client_id)) || "Mostrador",
      o.status,
      o.channel,
      o.payment_method ?? o.fudo_payment ?? "",
      o.total,
      o.delivery_fee,
      Number(o.discount ?? 0),
    ]);
}
