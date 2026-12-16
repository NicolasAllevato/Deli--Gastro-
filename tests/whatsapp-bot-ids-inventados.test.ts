import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";

const { inventedProductIds } = await import("../workers/whatsapp-bot/src/orders/flow.ts");

describe("quote_order con ids inventados", () => {
  it("nombra los product_id que no son UUID de la carta", () => {
    const args = { items: [
      { product_id: "empanada_carne", qty: 6 },
      { product_id: "00000000-0000-4000-8000-000000000011", qty: 2 },
      { product_id: "pizza_jamon_morron", qty: 1 },
    ] };
    assert.deepEqual(inventedProductIds(args), ["empanada_carne", "pizza_jamon_morron"]);
  });
  it("con ids reales o argumentos raros no reporta nada", () => {
    assert.deepEqual(inventedProductIds({ items: [{ product_id: "00000000-0000-4000-8000-000000000011", qty: 1 }] }), []);
    assert.deepEqual(inventedProductIds(null), []);
    assert.deepEqual(inventedProductIds({ items: "x" }), []);
  });
});

const { suggestProducts } = await import("../workers/whatsapp-bot/src/orders/flow.ts");
const menu = [
  { id: "a", name: "Empanada de carne", description: null, price: 1800, category: "Empanadas" },
  { id: "b", name: "Empanada de pollo", description: null, price: 1700, category: "Empanadas" },
  { id: "c", name: "Agua sin gas 500 ml", description: null, price: 1500, category: "Bebidas" },
  { id: "d", name: "Agua con gas 500 ml", description: null, price: 1500, category: "Bebidas" },
  { id: "e", name: "Jamón y morrones grande", description: null, price: 15500, category: "Pizzas" },
];

describe("sugerencias para ids inventados", () => {
  it("encuentra el producto real por las palabras del slug", () => {
    assert.deepEqual(suggestProducts("empanada_de_carne", menu).map((p) => p.id), ["a"]);
    assert.deepEqual(suggestProducts("agua_sin_gas", menu).map((p) => p.id), ["c"]);
    assert.deepEqual(suggestProducts("pizza_jamon_y_morron", menu).map((p) => p.id), ["e"]);
  });
  it("tolera letras dobles mal escritas («muza_porcion»)", () => {
    const pizzas = [{ ...menu[4]!, id: "g", name: "Grande Muzzarella" }, { ...menu[4]!, id: "p", name: "Porcion Muzzarella" }];
    assert.deepEqual(suggestProducts("muza_porcion", pizzas).map((p) => p.id), ["p"]);
    assert.deepEqual(suggestProducts("muzzarella", pizzas).map((p) => p.id), ["g", "p"]);
  });
  it("sin coincidencia devuelve vacío", () => {
    assert.deepEqual(suggestProducts("sushi", menu), []);
  });
});

const { resolveInventedIds } = await import("../workers/whatsapp-bot/src/orders/flow.ts");

describe("resolución automática de ids inventados", () => {
  it("reemplaza cada slug con una única coincidencia y deja los ids reales", () => {
    const out = resolveInventedIds({ items: [
      { product_id: "empanada_carne", qty: 6 },
      { product_id: "00000000-0000-4000-8000-000000000011", qty: 2 },
    ], address: "Juramento 1500" }, menu) as { items: { product_id: string }[]; address: string };
    assert.deepEqual(out.items.map((i) => i.product_id), ["a", "00000000-0000-4000-8000-000000000011"]);
    assert.equal(out.address, "Juramento 1500");
  });
  it("si un slug es ambiguo o no existe, no adivina", () => {
    assert.equal(resolveInventedIds({ items: [{ product_id: "agua", qty: 1 }] }, menu), null);
    assert.equal(resolveInventedIds({ items: [{ product_id: "sushi", qty: 1 }] }, menu), null);
  });
});

describe("desempate por el texto del cliente", () => {
  const m = [
    ...menu,
    { id: "f", name: "Porción de jamón y morrones", description: null, price: 3000, category: "Pizzas" },
    { id: "g", name: "Baila Ahora (Gde Muzza + Gde Jamon y Morrones + Gaseosa)", description: null, price: 30000, category: "Promos" },
  ];
  it("«una grande de jamón y morrón» elige la grande", () => {
    const out = resolveInventedIds({ items: [{ product_id: "pizza_jamon_morron", qty: 1 }] }, m, "y una grande de jamón y morrón") as { items: { product_id: string }[] };
    assert.equal(out.items[0]!.product_id, "e");
  });
  it("sin pista de tamaño no adivina", () => {
    assert.equal(resolveInventedIds({ items: [{ product_id: "pizza_jamon_morron", qty: 1 }] }, m, "una de jamón y morrón"), null);
  });
});
