import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTestDb } from "./helpers/sqlite-d1.ts";
import { MAX_LINE_REPAIRS_PER_RUN, insertLinesIfEmpty, ordersNeedingLines, repairLineRows, repairOrderLines } from "../workers/fudo-gateway/src/line-repair.ts";
import { EMPTY_CATALOG } from "../workers/fudo-gateway/src/sale-lines.ts";

const order = (n: number) => ({ id: `o${n}`, fudo_order_id: n });

describe("ordersNeedingLines", () => {
  it("toma solo pedidos sin líneas cuya venta está en la ventana", () => {
    const existing = [order(1), order(2), order(3)];
    const r = ordersNeedingLines(existing, new Set(["o1"]), new Set([1, 2]));
    assert.deepEqual(r.map((o) => o.id), ["o2"]);
  });

  it("acota la cantidad por corrida", () => {
    const existing = Array.from({ length: 40 }, (_, i) => order(i + 1));
    const r = ordersNeedingLines(existing, new Set(), new Set(existing.map((o) => o.fudo_order_id)));
    assert.equal(r.length, MAX_LINE_REPAIRS_PER_RUN);
  });

  it("rota los cupos: los que siguen vacíos no ocupan siempre los mismos", () => {
    const existing = Array.from({ length: 40 }, (_, i) => order(i + 1));
    const ids = new Set(existing.map((o) => o.fudo_order_id));
    const first = ordersNeedingLines(existing, new Set(), ids, 15, 0).map((o) => o.id);
    const second = ordersNeedingLines(existing, new Set(), ids, 15, 15).map((o) => o.id);
    const third = ordersNeedingLines(existing, new Set(), ids, 15, 30).map((o) => o.id);
    assert.equal(new Set([...first, ...second]).size, 30);
    assert.equal(new Set([...first, ...second, ...third]).size, 40);
  });

  it("no hace nada si todos tienen líneas", () => {
    assert.deepEqual(ordersNeedingLines([order(1)], new Set(["o1"]), new Set([1])), []);
  });
});

describe("repairLineRows", () => {
  it("arma filas con order_id y descarta ítems cancelados", () => {
    const items = [
      { productId: 10, quantity: 2, price: 1500, canceled: false, comment: null },
      { productId: 11, quantity: 1, price: 900, canceled: true, comment: null },
    ];
    const mapped = new Map([[10, { id: "p-10", name: "Muzzarella" }]]);
    const rows = repairLineRows("o9", items, mapped, EMPTY_CATALOG);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.order_id, "o9");
    assert.equal(rows[0]!.product_id, "p-10");
    assert.equal(rows[0]!.qty, 2);
  });

  it("devuelve vacío si la venta sigue sin ítems", () => {
    assert.deepEqual(repairLineRows("o9", [], new Map(), EMPTY_CATALOG), []);
  });
});

const ITEMS = [
  { productId: 10, quantity: 2, price: 1500.5, canceled: false, comment: null },
  { productId: 12, quantity: 1, price: 900, canceled: false, comment: "sin sal" },
];
const MAPPED = new Map([[10, { id: "p-10", name: "Muzzarella" }], [12, { id: "p-12", name: "Fugazzeta" }]]);
const count = (db: ReturnType<typeof createTestDb>, orderId: string): number =>
  (db.raw.prepare("SELECT count(*) AS n FROM order_items WHERE order_id = ?").get(orderId) as { n: number }).n;

function seedOrders(db: ReturnType<typeof createTestDb>) {
  db.raw.exec("PRAGMA foreign_keys = OFF");
  db.raw.exec("INSERT INTO orders (id, status, items_desc, channel, fudo_order_id) VALUES ('A', 'Recibidos', 'Venta Fudo #1', 'fudo', 1), ('B', 'Recibidos', 'Venta Fudo #2', 'fudo', 2)");
}

describe("reparación idempotente (SQLite real)", () => {
  const rows = repairLineRows("A", ITEMS, MAPPED, EMPTY_CATALOG);

  it("inserta las líneas una sola vez aunque se repita", async () => {
    const db = createTestDb();
    seedOrders(db);
    assert.equal(await insertLinesIfEmpty(db, "A", rows), 2);
    assert.equal(await insertLinesIfEmpty(db, "A", rows), 0);
    assert.equal(count(db, "A"), 2);
    const first = db.raw.prepare("SELECT unit_price_cents AS c, fudo_product_id AS f, is_combo AS k FROM order_items WHERE order_id = 'A' AND name = ?").get(rows[0]!.name) as { c: number; f: number; k: number };
    assert.deepEqual({ ...first }, { c: 150050, f: 10, k: 0 });
  });

  it("dos reparaciones en paralelo no duplican y la segunda no pisa el texto", async () => {
    const db = createTestDb();
    seedOrders(db);
    const run = () =>
      repairOrderLines({
        db, orders: [{ id: "A", fudo_order_id: 1 }, { id: "B", fudo_order_id: 2 }], mapped: MAPPED, catalog: EMPTY_CATALOG, dryRun: false,
        loadItems: async () => ({ items: ITEMS, fetched: false }),
      });
    const [r1, r2] = await Promise.all([run(), run()]);
    assert.equal(count(db, "A"), 2);
    assert.equal(count(db, "B"), 2);
    assert.equal(r1.repaired + r2.repaired, 2);
    const desc = (db.raw.prepare("SELECT items_desc AS d FROM orders WHERE id = 'A'").get() as { d: string }).d;
    assert.doesNotMatch(desc, /^Venta Fudo #/);
  });

  it("no toca un pedido que ya tiene líneas ni en dry-run escribe", async () => {
    const db = createTestDb();
    seedOrders(db);
    await insertLinesIfEmpty(db, "A", rows);
    const dry = await repairOrderLines({
      db, orders: [{ id: "B", fudo_order_id: 2 }], mapped: MAPPED, catalog: EMPTY_CATALOG, dryRun: true,
      loadItems: async () => ({ items: ITEMS, fetched: true }),
    });
    assert.deepEqual(dry, { repaired: 1, subrequests: 1 });
    assert.equal(count(db, "B"), 0);
    const again = await repairOrderLines({
      db, orders: [{ id: "A", fudo_order_id: 1 }], mapped: MAPPED, catalog: EMPTY_CATALOG, dryRun: false,
      loadItems: async () => ({ items: ITEMS, fetched: false }),
    });
    assert.equal(again.repaired, 0);
    assert.equal(count(db, "A"), 2);
  });

  it("una venta que sigue vacía o con error no frena a las demás", async () => {
    const db = createTestDb();
    seedOrders(db);
    const errors: number[] = [];
    const r = await repairOrderLines({
      db, orders: [{ id: "A", fudo_order_id: 1 }, { id: "B", fudo_order_id: 2 }], mapped: MAPPED, catalog: EMPTY_CATALOG, dryRun: false,
      loadItems: async (o) => { if (o.id === "A") throw new Error("boom"); return { items: ITEMS, fetched: true }; },
      onError: (o) => errors.push(o.fudo_order_id),
    });
    assert.deepEqual(errors, [1]);
    assert.equal(r.repaired, 1);
    assert.equal(count(db, "B"), 2);
  });
});
