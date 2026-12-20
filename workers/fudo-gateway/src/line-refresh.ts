import type { SqlDatabase } from "../../../src/lib/data/sql.ts";
import { INSERT_LINES_FROM_JSON, MAX_LINE_REPAIRS_PER_RUN, linesPayload, repairLineRows } from "./line-repair.ts";
import { saleItemsDesc, type FudoCatalogIndex } from "./sale-lines.ts";
import type { ExistingOrder, FudoItem, FudoSale } from "./sales.ts";

/**
 * Refresco de las líneas (order_items) de pedidos de Fudo ya importados cuando la venta cambió en Fudo
 * (ítem agregado, anulado o cambiado por otro). Los ítems ya vienen en el listado de la corrida: no hay pedidos extra a Fudo.
 */

export interface StoredLine {
  qty: number | string;
  /** Pesos (la capa de datos convierte los centavos). */
  unit_price: number | string;
  fudo_product_id: number | null;
}

export interface RefreshCandidate {
  id: string;
  fudo_order_id: number;
  items: FudoItem[];
}

interface Comparable {
  productId: number | null;
  qty: number;
  cents: number;
}

/** Cada ítem a precio > 0 es una línea propia (los internos, gustos y opcionales, van a $0): se comparan solo esos. */
const fromItems = (items: readonly FudoItem[]): Comparable[] =>
  items.filter((i) => !i.canceled && i.price > 0).map((i) => ({ productId: i.productId, qty: i.quantity, cents: Math.round(i.price * 100) }));

const fromStored = (lines: readonly StoredLine[]): Comparable[] =>
  lines
    .filter((l) => Number(l.unit_price) > 0)
    .map((l) => ({ productId: l.fudo_product_id ?? null, qty: Number(l.qty), cents: Math.round(Number(l.unit_price) * 100) * Number(l.qty) }));

const groupByKey = (rows: readonly Comparable[]): Map<string, Comparable[]> => {
  const out = new Map<string, Comparable[]>();
  for (const r of rows) {
    const key = `${r.productId ?? "-"}|${r.qty}`;
    out.set(key, [...(out.get(key) ?? []), r]);
  }
  return out;
};

/**
 * ¿Las líneas guardadas ya no coinciden con los ítems de Fudo? Compara como multiconjunto (producto, cantidad, importe de línea).
 * El precio unitario guardado está redondeado a centavos: el importe se compara con una tolerancia de un centavo por unidad.
 */
export function linesDiffer(items: readonly FudoItem[], stored: readonly StoredLine[]): boolean {
  const want = groupByKey(fromItems(items));
  const have = groupByKey(fromStored(stored));
  if (want.size !== have.size) return true;
  for (const [key, wantRows] of want) {
    const haveRows = have.get(key);
    if (!haveRows || haveRows.length !== wantRows.length) return true;
    const a = wantRows.map((r) => r.cents).sort((x, y) => x - y);
    const b = haveRows.map((r) => r.cents).sort((x, y) => x - y);
    const tolerance = Math.max(1, wantRows[0]!.qty);
    if (a.some((cents, i) => Math.abs(cents - b[i]!) > tolerance)) return true;
  }
  return false;
}

/**
 * Pedidos de Fudo con líneas cuya venta cambió. No refresca: ventas anuladas, pedidos que no son de Fudo, ventas sin ítems ni
 * respuestas incompletas (falta algún ítem: nunca se borra con datos parciales). Los pedidos sin ninguna línea los repara line-repair.
 * `rotation` reparte los cupos entre corridas, igual que `ordersNeedingLines`.
 */
export function ordersNeedingRefresh(args: {
  existing: readonly ExistingOrder[];
  sales: ReadonlyMap<number, FudoSale>;
  itemsById: ReadonlyMap<number, FudoItem>;
  storedByOrder: ReadonlyMap<string, readonly StoredLine[]>;
  max?: number;
  rotation?: number;
}): RefreshCandidate[] {
  const { existing, sales, itemsById, storedByOrder, max = MAX_LINE_REPAIRS_PER_RUN, rotation = 0 } = args;
  const pending: RefreshCandidate[] = [];
  for (const o of existing) {
    const sale = sales.get(o.fudo_order_id);
    const stored = storedByOrder.get(o.id);
    if (o.channel !== "fudo" || !sale || !stored?.length || sale.saleState === "CANCELED" || sale.itemIds.length === 0) continue;
    const items = sale.itemIds.map((id) => itemsById.get(id));
    if (items.some((i) => i === undefined)) continue;
    const complete = items as FudoItem[];
    if (linesDiffer(complete, stored)) pending.push({ id: o.id, fudo_order_id: o.fudo_order_id, items: complete });
  }
  if (pending.length <= max) return pending;
  const start = ((rotation % pending.length) + pending.length) % pending.length;
  return [...pending.slice(start), ...pending.slice(0, start)].slice(0, max);
}

/** Reemplazo atómico: un solo batch borra las líneas, inserta las nuevas y actualiza el texto del pedido. */
export async function replaceLinesAtomically(
  db: SqlDatabase,
  order: RefreshCandidate,
  mapped: ReadonlyMap<number, { id: string; name: string }>,
  catalog: FudoCatalogIndex,
): Promise<void> {
  const rows = repairLineRows(order.id, order.items, mapped, catalog);
  const desc = rows.length ? saleItemsDesc(rows) : `Venta Fudo #${order.fudo_order_id}`;
  await db.batch([
    db.prepare("DELETE FROM order_items WHERE order_id = ?").bind(order.id),
    ...(rows.length ? [db.prepare(INSERT_LINES_FROM_JSON).bind(order.id, linesPayload(rows))] : []),
    db.prepare("UPDATE orders SET items_desc = ? WHERE id = ? AND channel = 'fudo'").bind(desc, order.id),
  ]);
}

export interface RefreshResult {
  refreshed: number;
  /** Ids de los pedidos que sí se refrescaron: el resto sigue con líneas viejas. */
  refreshedIds: string[];
  /** Un batch por pedido: se descuenta del presupuesto de subrequests de la corrida. */
  subrequests: number;
}

/** Refresca los pedidos dados; un error en uno no frena a los demás (se reintenta en la próxima corrida). */
export async function refreshOrderLines(args: {
  db: SqlDatabase;
  orders: readonly RefreshCandidate[];
  mapped: ReadonlyMap<number, { id: string; name: string }>;
  catalog: FudoCatalogIndex;
  onError?: (order: RefreshCandidate, err: unknown) => void;
}): Promise<RefreshResult> {
  const { db, orders, mapped, catalog, onError } = args;
  const refreshedIds: string[] = [];
  for (const order of orders) {
    try {
      await replaceLinesAtomically(db, order, mapped, catalog);
      refreshedIds.push(order.id);
    } catch (e) {
      onError?.(order, e);
    }
  }
  return { refreshed: refreshedIds.length, refreshedIds, subrequests: orders.length };
}
