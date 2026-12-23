/** Cuerpo a Fudo de una promo con opciones propias: lo elegido va a $0 (subitem o ítem aparte) y el total es el de la promo. SIN VERIFICAR contra Fudo real. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";

const { buildFudoOrder } = await import("../workers/fudo-gateway/src/payload.ts");

const PROMO = "00000003-0000-4000-8000-000000000000";
const maps = { products: new Map([[PROMO, 50]]), payments: new Map([["Efectivo", 1]]) };
const base = { id: "abcd0000-0000-4000-8000-000000000000", channel: "web", delivery_fee: 0, delivery_address: "Calle 1", payment_method: "Efectivo", notes: "Sin cebolla", client: null };

const options = [
  { qty: 4, name: "Carne", fudo_product_id: 31, group_fudo_id: null, as_item: true, price: 0 },
  { qty: 2, name: "Jamón", fudo_product_id: 32, group_fudo_id: null, as_item: true, price: 0 },
  { qty: 1, name: "Pepsi", fudo_product_id: 300, group_fudo_id: 3, price: 0 },
];

describe("buildFudoOrder con opciones de grupos propios", () => {
  it("1 promo: el ítem de la promo lleva el precio, lo elegido va a $0 y el total cierra sin descuento", () => {
    const r = buildFudoOrder({ ...base, total: 39000, items: [{ product_id: PROMO, name: "Promo familiar", qty: 1, unit_price: 39000, fudo_options: options }] }, maps);
    assert.ok(r.ok, JSON.stringify(r));
    assert.deepEqual(r.body.order.items, [
      { product: { id: 50 }, quantity: 1, price: 39000, subitems: [{ productId: 300, productGroupId: 3, quantity: 1, price: 0 }] },
      { product: { id: 31 }, quantity: 4, price: 0 },
      { product: { id: 32 }, quantity: 2, price: 0 },
    ]);
    assert.equal(r.body.order.payment?.total, 39000);
    assert.equal(r.body.order.discounts, undefined);
  });

  it("2 unidades: $78.000 y el doble de productos elegidos, todos a $0", () => {
    const r = buildFudoOrder({ ...base, total: 78000, items: [{ product_id: PROMO, name: "Promo familiar", qty: 2, unit_price: 39000, fudo_options: options }] }, maps);
    assert.ok(r.ok);
    const items = r.body.order.items;
    assert.equal(items.filter((i) => i.product.id === 50).length, 2);
    assert.deepEqual(items.filter((i) => i.product.id === 31).map((i) => [i.quantity, i.price]), [[8, 0]]);
    assert.deepEqual(items.filter((i) => i.product.id === 32).map((i) => [i.quantity, i.price]), [[4, 0]]);
    assert.ok(items.filter((i) => i.product.id === 50).every((i) => i.subitems?.every((s) => s.price === 0)));
    assert.equal(r.body.order.discounts, undefined);
  });

  it("el comentario deja claro a cocina de qué promo son los ítems aparte, después de la nota del cliente y sin repetir «Promo»", () => {
    const r = buildFudoOrder({ ...base, total: 78000, items: [{ product_id: PROMO, name: "Promo familiar", qty: 2, unit_price: 39000, fudo_options: options }] }, maps);
    assert.ok(r.ok);
    assert.match(r.body.order.comment ?? "", /^Sin cebolla · Promo familiar \(x2\): por unidad 4 Carne, 2 Jamón, 1 Pepsi$/);
  });

  it("un suelto igual a un elegido conserva su precio", () => {
    const m = { products: new Map([[PROMO, 50], ["suelto", 31]]), payments: maps.payments };
    const r = buildFudoOrder({ ...base, total: 42000, items: [
      { product_id: PROMO, name: "Promo", qty: 1, unit_price: 39000, fudo_options: options },
      { product_id: "suelto", name: "Empanada de carne", qty: 1, unit_price: 3000 },
    ] }, m);
    assert.ok(r.ok);
    assert.deepEqual(r.body.order.items.filter((i) => i.product.id === 31).map((i) => i.price).sort(), [0, 3000]);
  });

  it("sin la marca as_item (Worker viejo o dato incompleto) una opción sin grupo sigue rechazando el pedido", () => {
    const r = buildFudoOrder({ ...base, total: 39000, items: [{ product_id: PROMO, name: "Promo", qty: 1, unit_price: 39000, fudo_options: [{ qty: 1, name: "Carne", fudo_product_id: 31, group_fudo_id: null }] }] }, maps);
    assert.deepEqual(r, { ok: false, reason: "Opciones sin mapear a Fudo: Carne" });
  });

  it("la suma de los ítems del cuerpo da el total del pedido: el vínculo de la venta importada (por total) sigue valiendo", () => {
    const r = buildFudoOrder({ ...base, delivery_fee: 1500, total: 79500, items: [{ product_id: PROMO, name: "Promo familiar", qty: 2, unit_price: 39000, fudo_options: options }] }, maps);
    assert.ok(r.ok);
    const sum = r.body.order.items.reduce((acc, i) => acc + i.quantity * (i.price + (i.subitems ?? []).reduce((a, s) => a + s.price * s.quantity, 0)), 0);
    assert.equal(sum + (r.body.order.shippingCost ?? 0), 79500);
    assert.equal(r.body.order.payment?.total, 79500);
  });

  it("la nota del cliente y el pago van primero; la de promo se corta con lo que sobre y lo elegido igual viaja", () => {
    const notes = "x".repeat(200);
    const r = buildFudoOrder({ ...base, notes, payment_method: "Cuenta corriente", total: 39000, items: [{ product_id: PROMO, name: "Alfajores", qty: 1, unit_price: 39000, fudo_options: options }] }, maps);
    assert.ok(r.ok);
    const comment = r.body.order.comment ?? "";
    assert.ok(comment.length <= 254);
    assert.ok(comment.startsWith(`${notes} · Pago: Cuenta corriente · Promo Alfajores`));
    assert.equal(r.body.order.items.filter((i) => i.product.id === 31).length, 1);
  });

  it("sin lugar para la nota de promo, queda la del cliente entera y los ítems siguen", () => {
    const notes = "y".repeat(250);
    const r = buildFudoOrder({ ...base, notes, total: 39000, items: [{ product_id: PROMO, name: "Promo", qty: 1, unit_price: 39000, fudo_options: options }] }, maps);
    assert.ok(r.ok);
    assert.equal(r.body.order.comment, notes);
    assert.equal(r.body.order.items.length, 3);
  });
});
