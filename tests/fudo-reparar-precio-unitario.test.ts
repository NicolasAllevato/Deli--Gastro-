import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

const { sqlContar, sqlAplicar } = await import("../d1/scripts/reparar-precio-unitario-fudo.mjs");

function nuevaBase() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE orders (id TEXT PRIMARY KEY, channel TEXT NOT NULL, total_cents INTEGER NOT NULL);
    CREATE TABLE order_items (id TEXT PRIMARY KEY, order_id TEXT NOT NULL, name TEXT, qty INTEGER NOT NULL, unit_price_cents INTEGER NOT NULL);
    CREATE TABLE clients (id TEXT PRIMARY KEY, total_points INTEGER);`);
  return db;
}
const pedido = (db: DatabaseSync, id: string, channel: string, total: number, items: Array<[number, number]>) => {
  db.prepare("INSERT INTO orders VALUES (?, ?, ?)").run(id, channel, total);
  items.forEach(([qty, price], n) => db.prepare("INSERT INTO order_items VALUES (?, ?, 'x', ?, ?)").run(`${id}-${n}`, id, qty, price));
};
const precios = (db: DatabaseSync, id: string) =>
  (db.prepare("SELECT unit_price_cents p FROM order_items WHERE order_id = ? ORDER BY id").all(id) as Array<{ p: number }>).map((r) => r.p);

describe("reparación del precio unitario de ventas de Fudo", () => {
  it("divide por la cantidad solo en pedidos cuyo subtotal por línea suma el total", () => {
    const db = nuevaBase();
    pedido(db, "a1", "fudo", 1050000, [[3, 1050000]]);
    pedido(db, "a2", "fudo", 1700000, [[3, 1500000], [1, 200000]]);
    pedido(db, "ok", "fudo", 1050000, [[3, 350000]]);
    pedido(db, "propio", "web", 1050000, [[3, 1050000]]);
    pedido(db, "qty1", "fudo", 500000, [[1, 500000]]);
    pedido(db, "b", "fudo", 250, [[1, 2500000]]);
    db.exec(sqlAplicar());
    assert.deepEqual(precios(db, "a1"), [350000]);
    assert.deepEqual(precios(db, "a2"), [500000, 200000]);
    assert.deepEqual(precios(db, "ok"), [350000]);
    assert.deepEqual(precios(db, "propio"), [1050000]);
    assert.deepEqual(precios(db, "qty1"), [500000]);
    assert.deepEqual(precios(db, "b"), [2500000]);
  });

  it("es idempotente y guarda el valor viejo una sola vez", () => {
    const db = nuevaBase();
    pedido(db, "a1", "fudo", 1050000, [[3, 1050000]]);
    db.exec(sqlAplicar());
    db.exec(sqlAplicar());
    assert.deepEqual(precios(db, "a1"), [350000]);
    const r = db.prepare("SELECT unit_price_cents_anterior a FROM order_items_precio_fudo_respaldo").all() as Array<{ a: number }>;
    assert.deepEqual(r.map((x) => x.a), [1050000]);
  });

  it("redondea al centavo y tolera 1 % de diferencia con el total", () => {
    const db = nuevaBase();
    pedido(db, "r", "fudo", 1000, [[3, 1005]]);
    pedido(db, "lejos", "fudo", 1000, [[3, 1200]]);
    db.exec(sqlAplicar());
    assert.deepEqual(precios(db, "r"), [335]);
    assert.deepEqual(precios(db, "lejos"), [1200]);
  });

  it("no toca clientes ni otras tablas", () => {
    const db = nuevaBase();
    db.exec("INSERT INTO clients VALUES ('c', 10)");
    pedido(db, "a1", "fudo", 1050000, [[3, 1050000]]);
    db.exec(sqlAplicar());
    assert.equal((db.prepare("SELECT total_points t FROM clients").get() as { t: number }).t, 10);
    assert.equal((db.prepare("SELECT total_cents t FROM orders").get() as { t: number }).t, 1050000);
  });

  it("contar no modifica y cuenta candidatos y sin explicar", () => {
    const db = nuevaBase();
    pedido(db, "a1", "fudo", 1050000, [[3, 1050000]]);
    pedido(db, "b", "fudo", 250, [[1, 2500000]]);
    const sentencias = sqlContar().split(/;\s*\n/).map((s) => s.replace(/^--.*$/gm, "").trim()).filter(Boolean);
    const filas = sentencias.map((s) => db.prepare(s).all() as Array<Record<string, number | string>>);
    assert.equal(filas[0][0].pedidos_a_reparar, 1);
    assert.equal(filas[1][0].lineas_a_reparar, 1);
    assert.equal(filas[2][0].pedidos_con_lineas_2x_total_sin_explicar, 1);
    assert.equal(filas[3][0].order_id, "b");
    assert.deepEqual(precios(db, "a1"), [1050000]);
  });
});
