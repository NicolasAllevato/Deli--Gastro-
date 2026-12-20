// SQL del completado histórico de descuentos y líneas de ventas de Fudo (scripts/backfill-fudo-descuentos.mjs).
// Solo arma texto: no habla con ninguna base. Los valores van escapados como literales SQL (el archivo se corre con wrangler).

import { computeSaleDiscount } from "../../workers/fudo-gateway/src/discounts.ts";

export const BACKUP_TABLE = "order_items_respaldo_detalle";
const ITEM_COLUMNS = "id, order_id, product_id, name, qty, unit_price_cents, created_at, fudo_product_id, fudo_comment, fudo_options, is_combo";

/** Literal SQL: NULL, entero o texto entre comillas simples con las comillas duplicadas. */
export function sqlLiteral(value) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Número inválido para SQL.");
    return String(Math.round(value));
  }
  if (typeof value === "boolean") return value ? "1" : "0";
  return `'${String(value).replace(/\u0000/g, "").replace(/'/g, "''")}'`;
}

const byFudoOrder = (fudoOrderId, alias = "") => `${alias}fudo_order_id = ${sqlLiteral(fudoOrderId)} AND ${alias}channel = 'fudo'`;

/** UPDATE del descuento solo si el pedido todavía lo tiene en 0; null si la venta no tuvo descuento. */
export function discountUpdateSql({ fudoOrderId, discount, label }) {
  const cents = Math.round(discount * 100);
  if (!(cents > 0)) return null;
  return `UPDATE orders SET discount_cents = ${cents}, discount_label = ${sqlLiteral(label)} WHERE ${byFudoOrder(fudoOrderId)} AND discount_cents = 0;`;
}

/**
 * Descuento de cada venta a partir de lo leído de Fudo. Una venta anulada, sin ítems o con ítems/descuentos que
 * `included` no trae (respuesta incompleta) se omite: no se calcula con datos parciales.
 * @returns {{ rows: Array<{ fudoOrderId: number, discount: number, label: string | null }>, skipped: number }}
 */
export function saleDiscountRows(sales, itemsById, discountsById) {
  const rows = [];
  let skipped = 0;
  for (const sale of sales) {
    const discountIds = sale.discountIds ?? [];
    if (sale.saleState === "CANCELED") continue;
    const items = sale.itemIds.map((id) => itemsById.get(id));
    const discounts = discountIds.map((id) => discountsById.get(id));
    if (items.some((i) => !i) || discounts.some((d) => !d) || (items.length === 0 && discountIds.length > 0)) {
      skipped++;
      continue;
    }
    const { discount, label } = computeSaleDiscount(items, discounts);
    if (discount > 0) rows.push({ fudoOrderId: sale.id, discount, label });
  }
  return { rows, skipped };
}

/**
 * Reemplazo de las líneas de una venta: respaldo de las filas actuales, DELETE, INSERT de las nuevas y items_desc.
 * Todo por `fudo_order_id` (el script no lee D1 para esto): si el pedido no existe, ninguna sentencia hace nada.
 */
export function linesReplaceSql({ fudoOrderId, lines, itemsDesc }) {
  const target = `(SELECT id FROM orders WHERE ${byFudoOrder(fudoOrderId)})`;
  const inserts = lines.map(
    (l) =>
      `INSERT INTO order_items (id, order_id, product_id, name, qty, unit_price_cents, fudo_product_id, fudo_comment, fudo_options, is_combo) ` +
      `SELECT lower(hex(randomblob(16))), o.id, ${sqlLiteral(l.product_id)}, ${sqlLiteral(l.name)}, ${sqlLiteral(l.qty)}, ${sqlLiteral(Math.round(l.unit_price * 100))}, ` +
      `${sqlLiteral(l.fudo_product_id)}, ${sqlLiteral(l.fudo_comment)}, ${sqlLiteral(l.fudo_options ? JSON.stringify(l.fudo_options) : null)}, ${l.is_combo ? 1 : 0} ` +
      `FROM orders o WHERE ${byFudoOrder(fudoOrderId, "o.")};`,
  );
  return [
    `INSERT INTO ${BACKUP_TABLE} (${ITEM_COLUMNS}, respaldado_en) SELECT ${ITEM_COLUMNS}, datetime('now') FROM order_items WHERE order_id = ${target};`,
    `DELETE FROM order_items WHERE order_id = ${target};`,
    ...inserts,
    `UPDATE orders SET items_desc = ${sqlLiteral(itemsDesc)} WHERE ${byFudoOrder(fudoOrderId)};`,
  ];
}

/** Archivo .sql completo: tabla de respaldo (si hace falta), descuentos y reemplazos de líneas. */
export function buildBackfillSql({ discountRows, lineReplacements, generatedAt }) {
  const out = [
    `-- Completado histórico de descuentos de ventas de Fudo (generado ${generatedAt}).`,
    "-- Correr con: wrangler d1 execute deli-gastro --remote --file=<este archivo> (cuenta Opsyn-La gambeta Dely).",
    "-- Antes tiene que estar aplicada la migración 0050. Solo toca pedidos channel = 'fudo' con descuento en 0.",
  ];
  if (lineReplacements.length) {
    out.push(`CREATE TABLE IF NOT EXISTS ${BACKUP_TABLE} AS SELECT ${ITEM_COLUMNS}, '' AS respaldado_en FROM order_items WHERE 0;`);
  }
  for (const r of discountRows) {
    const sql = discountUpdateSql(r);
    if (sql) out.push(sql);
  }
  for (const r of lineReplacements) out.push(...linesReplaceSql(r));
  return `${out.join("\n")}\n`;
}
