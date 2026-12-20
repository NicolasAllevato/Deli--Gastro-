import type { SqlDatabase } from "../../../src/lib/data/sql.ts";
import { buildSaleLines, saleItemsDesc, type FudoCatalogIndex, type OrderLineInsert, type SaleLineItem } from "./sale-lines.ts";

/**
 * Reparación de líneas (order_items) de pedidos de Fudo que entraron sin ítems: una venta se importa vacía y
 * después se completa en Fudo, pero el camino de updates solo actualiza total/estado.
 *
 * Idempotencia: el INSERT es condicional en una sola sentencia (`WHERE NOT EXISTS` sobre el mismo pedido), así que
 * dos corridas simultáneas nunca duplican las líneas: la segunda inserta 0 filas.
 */

/** Tope de pedidos que se reparan por corrida: cada uno cuesta hasta 3 subrequests (GET de la venta, INSERT, UPDATE). */
export const MAX_LINE_REPAIRS_PER_RUN = 15;

interface RepairOrder {
  id: string;
  fudo_order_id: number;
}

/**
 * Pedidos ya guardados que no tienen ninguna línea y cuya venta está en la ventana revisada, acotados a `max`.
 * `rotation` (p. ej. el número de franja horaria de la corrida) desplaza el punto de partida: los que siguen vacíos
 * en Fudo no ocupan siempre los mismos cupos y todos terminan teniendo su turno.
 */
export function ordersNeedingLines<T extends RepairOrder>(
  existing: readonly T[],
  orderIdsWithLines: ReadonlySet<string>,
  saleIds: ReadonlySet<number>,
  max: number = MAX_LINE_REPAIRS_PER_RUN,
  rotation = 0,
  /** Ventas con ítems que están todos anulados: no hay nada que reparar y no deben ocupar cupo cada corrida. */
  emptiedSaleIds: ReadonlySet<number> = new Set(),
): T[] {
  const pending = existing.filter((o) => !orderIdsWithLines.has(o.id) && saleIds.has(o.fudo_order_id) && !emptiedSaleIds.has(o.fudo_order_id));
  if (pending.length <= max) return pending;
  const start = ((rotation % pending.length) + pending.length) % pending.length;
  return [...pending.slice(start), ...pending.slice(0, start)].slice(0, max);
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

/** Líneas como las lee `json_each` en los INSERT de order_items (parámetro `?` con este JSON). */
export function linesPayload(rows: readonly OrderLineInsert[]): string {
  return JSON.stringify(
    rows.map((l) => ({
      product_id: l.product_id,
      name: l.name,
      qty: l.qty,
      unit_price_cents: Math.round(l.unit_price * 100),
      fudo_product_id: l.fudo_product_id,
      fudo_comment: l.fudo_comment,
      fudo_options: l.fudo_options,
      is_combo: l.is_combo ? 1 : 0,
    })),
  );
}

/** Parámetros: order_id, JSON de `linesPayload`. */
export const INSERT_LINES_FROM_JSON = `INSERT INTO order_items (id, order_id, product_id, name, qty, unit_price_cents, fudo_product_id, fudo_comment, fudo_options, is_combo)
SELECT lower(hex(randomblob(16))), ?, json_extract(j.value, '$.product_id'), json_extract(j.value, '$.name'), json_extract(j.value, '$.qty'),
       json_extract(j.value, '$.unit_price_cents'), json_extract(j.value, '$.fudo_product_id'), json_extract(j.value, '$.fudo_comment'),
       json_extract(j.value, '$.fudo_options'), json_extract(j.value, '$.is_combo')
  FROM json_each(?) j`;

const INSERT_IF_EMPTY = `${INSERT_LINES_FROM_JSON}
 WHERE NOT EXISTS (SELECT 1 FROM order_items WHERE order_id = ?)`;

/** Inserta las líneas solo si el pedido sigue sin ninguna (atómico). Devuelve cuántas filas entraron. */
export async function insertLinesIfEmpty(db: SqlDatabase, orderId: string, rows: readonly OrderLineInsert[]): Promise<number> {
  if (rows.length === 0) return 0;
  const r = await db.prepare(INSERT_IF_EMPTY).bind(orderId, linesPayload(rows), orderId).run();
  return r.meta.changes;
}

export interface RepairResult {
  repaired: number;
  /** Subrequests gastados (para descontarlos del presupuesto de la corrida). */
  subrequests: number;
}

/**
 * Repara los pedidos dados. `loadItems` devuelve los ítems de la venta y declara si costó un subrequest (GET).
 * Un pedido que no se puede reparar no frena el resto: se reintenta cuando le toque otra vez.
 */
export async function repairOrderLines(args: {
  db: SqlDatabase;
  orders: ReadonlyArray<RepairOrder>;
  loadItems: (order: RepairOrder) => Promise<{ items: SaleLineItem[]; fetched: boolean }>;
  mapped: ReadonlyMap<number, { id: string; name: string }>;
  catalog: FudoCatalogIndex;
  dryRun: boolean;
  onError?: (order: RepairOrder, err: unknown) => void;
}): Promise<RepairResult> {
  const { db, orders, loadItems, mapped, catalog, dryRun, onError } = args;
  let repaired = 0;
  let subrequests = 0;
  for (const order of orders) {
    try {
      const { items, fetched } = await loadItems(order);
      if (fetched) subrequests++;
      const rows = repairLineRows(order.id, items, mapped, catalog);
      if (rows.length === 0) continue;
      if (dryRun) {
        repaired++;
        continue;
      }
      subrequests++;
      if ((await insertLinesIfEmpty(db, order.id, rows)) === 0) continue; // otra corrida ya las puso
      repaired++;
      subrequests++;
      // Solo si el texto sigue siendo el de relleno de una venta vacía.
      await db
        .prepare("UPDATE orders SET items_desc = ? WHERE id = ? AND channel = 'fudo' AND items_desc LIKE 'Venta Fudo #%'")
        .bind(saleItemsDesc(rows), order.id)
        .run();
    } catch (e) {
      onError?.(order, e);
    }
  }
  return { repaired, subrequests };
}
