import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTestDb } from "./helpers/sqlite-d1.ts";

const { sqlLiteral, discountUpdateSql, saleDiscountRows, linesReplaceSql, buildBackfillSql, BACKUP_TABLE } = await import("../scripts/lib/descuentos-sql.mjs");
const { parseFudoSales, parseFudoItem } = await import("../workers/fudo-gateway/src/sales.ts");
const { parseFudoDiscounts } = await import("../workers/fudo-gateway/src/discounts.ts");

describe("SQL del completado de descuentos", () => {
  it("escapa las comillas y los nulos", () => {
    assert.equal(sqlLiteral("Pizza d'Ana"), "'Pizza d''Ana'");
    assert.equal(sqlLiteral("'; DROP TABLE orders; --"), "'''; DROP TABLE orders; --'");
    assert.equal(sqlLiteral(null), "NULL");
    assert.equal(sqlLiteral(12.4), "12");
  });

  it("sin descuento no genera UPDATE", () => {
    assert.equal(discountUpdateSql({ fudoOrderId: 1, discount: 0, label: null }), null);
  });

  it("calcula descuentos de lo leído y omite lo incompleto o anulado", () => {
    const sale = (id: number, state: string, items: number[], discounts: number[]) => parseFudoSales({
      data: [{ id: String(id), attributes: { saleType: "TAKEAWAY", saleState: state }, relationships: { items: { data: items.map((i) => ({ id: String(i) })) }, discounts: { data: discounts.map((d) => ({ id: String(d) })) } } }],
    })[0]!;
    const item = (id: number, price: number) => parseFudoItem({ type: "Item", id: String(id), attributes: { quantity: 1, price }, relationships: { product: { data: { id: "10" } } } })!;
    const itemsById = new Map([[1, item(1, 1000)], [2, item(2, 1000)]]);
    const discountsById = parseFudoDiscounts([{ type: "Discount", id: "9", attributes: { amount: 0, percentage: 10 }, relationships: {} }]);
    const { rows, skipped } = saleDiscountRows(
      [sale(100, "CLOSED", [1, 2], [9]), sale(101, "CLOSED", [1, 3], [9]), sale(102, "CANCELED", [1], [9]), sale(103, "CLOSED", [1], [])],
      itemsById, discountsById,
    );
    assert.deepEqual(rows, [{ fudoOrderId: 100, discount: 200, label: "10 %" }]);
    assert.equal(skipped, 1);
  });

  it("el archivo corre en D1: pone el descuento solo en los que están en 0, reemplaza líneas y deja respaldo", () => {
    const db = createTestDb();
    db.raw.exec("PRAGMA foreign_keys = OFF");
    db.raw.exec(`
      INSERT INTO orders (id, status, items_desc, total_cents, channel, fudo_order_id, discount_cents) VALUES
        ('a', 'Finalizados', 'viejo', 1696000, 'fudo', 1, 0),
        ('b', 'Finalizados', 'viejo', 100000, 'fudo', 2, 5000),
        ('c', 'Finalizados', 'viejo', 100000, 'web', 3, 0);
      INSERT INTO order_items (id, order_id, name, qty, unit_price_cents) VALUES ('i1', 'a', 'Línea vieja', 1, 100);
    `);
    const sql = buildBackfillSql({
      generatedAt: "2026-12-19T00:00:00Z",
      discountRows: [
        { fudoOrderId: 1, discount: 4240, label: "Promo d'Ana 20 %" },
        { fudoOrderId: 2, discount: 999, label: null },
        { fudoOrderId: 3, discount: 999, label: null },
      ],
      lineReplacements: [{
        fudoOrderId: 1, itemsDesc: "1x O'Brien (2x Carne)",
        lines: [{ product_id: null, name: "O'Brien", qty: 1, unit_price: 9600, fudo_product_id: 10, fudo_comment: "sin 'sal'", fudo_options: [{ qty: 2, name: "Carne" }], is_combo: false }],
      }],
    });
    db.raw.exec(sql);
    db.raw.exec(sql.split("\n").filter((l) => !l.startsWith("--")).join("\n")); // correrlo dos veces no rompe
    const o = (id: string) => ({ ...(db.raw.prepare("SELECT discount_cents AS c, discount_label AS l, items_desc AS d FROM orders WHERE id = ?").get(id) as Record<string, unknown>) });
    assert.deepEqual(o("a"), { c: 424000, l: "Promo d'Ana 20 %", d: "1x O'Brien (2x Carne)" });
    assert.equal(o("b").c, 5000, "un descuento ya cargado no se pisa");
    assert.equal(o("c").c, 0, "solo pedidos de Fudo");
    const lines = db.raw.prepare("SELECT name, unit_price_cents AS c, fudo_comment AS m, fudo_options AS opt FROM order_items WHERE order_id = 'a'").all().map((r) => ({ ...(r as Record<string, unknown>) }));
    assert.deepEqual(lines, [{ name: "O'Brien", c: 960000, m: "sin 'sal'", opt: '[{"qty":2,"name":"Carne"}]' }]);
    const backup = db.raw.prepare(`SELECT name FROM ${BACKUP_TABLE} WHERE order_id = 'a'`).all().map((r) => ({ ...(r as Record<string, unknown>) }));
    assert.ok(backup.some((r) => r.name === "Línea vieja"), "las líneas anteriores quedaron en el respaldo");
  });

  it("si el pedido no existe, el reemplazo de líneas no hace nada", () => {
    const db = createTestDb();
    db.raw.exec(`CREATE TABLE ${BACKUP_TABLE} AS SELECT *, '' AS respaldado_en FROM order_items WHERE 0;`);
    for (const stmt of linesReplaceSql({ fudoOrderId: 99, itemsDesc: "x", lines: [{ product_id: null, name: "A", qty: 1, unit_price: 1, fudo_product_id: null, fudo_comment: null, fudo_options: null, is_combo: false }] })) db.raw.exec(stmt);
    assert.equal((db.raw.prepare("SELECT COUNT(*) AS n FROM order_items").get() as { n: number }).n, 0);
  });
});
