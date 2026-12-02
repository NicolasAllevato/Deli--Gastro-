import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MAX_LINE_REPAIRS_PER_RUN, ordersNeedingLines, repairLineRows } from "../workers/fudo-gateway/src/line-repair.ts";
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
