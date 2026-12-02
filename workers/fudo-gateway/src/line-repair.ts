import { buildSaleLines, type FudoCatalogIndex, type OrderLineInsert, type SaleLineItem } from "./sale-lines.ts";

/**
 * Reparación de líneas (order_items) de pedidos de Fudo que entraron sin ítems: una venta se importa vacía y
 * después se completa en Fudo, pero el camino de updates solo actualiza total/estado. Sin I/O: la parte de red
 * vive en sales-sync.ts.
 */

/** Tope de pedidos que se reparan por corrida: cada uno cuesta hasta 3 subrequests (GET de la venta, POST, PATCH). */
export const MAX_LINE_REPAIRS_PER_RUN = 15;

interface RepairOrder {
  id: string;
  fudo_order_id: number;
}

/**
 * Pedidos ya guardados que no tienen ninguna línea y cuya venta está en la ventana revisada, en el orden recibido
 * y acotados a `max`.
 */
export function ordersNeedingLines<T extends RepairOrder>(
  existing: readonly T[],
  orderIdsWithLines: ReadonlySet<string>,
  saleIds: ReadonlySet<number>,
  max: number = MAX_LINE_REPAIRS_PER_RUN,
): T[] {
  return existing.filter((o) => !orderIdsWithLines.has(o.id) && saleIds.has(o.fudo_order_id)).slice(0, max);
}

/** Filas de order_items listas para insertar (con order_id) a partir de los ítems de la venta. Vacío si no hay nada. */
export function repairLineRows(
  orderId: string,
  items: readonly SaleLineItem[],
  mapped: ReadonlyMap<number, { id: string; name: string }>,
  catalog: FudoCatalogIndex,
): Array<OrderLineInsert & { order_id: string }> {
  return buildSaleLines(items, mapped, catalog).map((l) => ({ ...l, order_id: orderId }));
}
