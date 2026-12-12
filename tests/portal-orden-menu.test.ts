import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { MAX_ORDEN_MENU, applyGroupOrder, parsePortalOrdenMenu, portalOrdenMenuSchema } from "../src/lib/portal-orden-menu.ts";
import { groupProducts } from "../src/lib/catalog/category-order.ts";
const P = await import("../src/lib/auth/permissions.ts");

const g = (...keys: string[]) => keys.map((key) => ({ key }));
const keys = (list: readonly { key: string }[]) => list.map((x) => x.key);

describe("portal_orden_menu: parser", () => {
  it("acepta un array de textos y un string JSON", () => {
    assert.deepEqual(parsePortalOrdenMenu(["pizzas", "bebidas"]), ["pizzas", "bebidas"]);
    assert.deepEqual(parsePortalOrdenMenu('["pizzas","bebidas"]'), ["pizzas", "bebidas"]);
  });
  it("ignora ausente, mal formado, no strings, vacíos y duplicados", () => {
    assert.deepEqual(parsePortalOrdenMenu(undefined), []);
    assert.deepEqual(parsePortalOrdenMenu(null), []);
    assert.deepEqual(parsePortalOrdenMenu("{no json"), []);
    assert.deepEqual(parsePortalOrdenMenu({ a: 1 }), []);
    assert.deepEqual(parsePortalOrdenMenu(["a", 3, null, "", "  ", "a", " b "]), ["a", "b"]);
  });
  it("respeta los topes de cantidad y largo", () => {
    const muchas = Array.from({ length: MAX_ORDEN_MENU + 10 }, (_, i) => `k${i}`);
    assert.equal(parsePortalOrdenMenu(muchas).length, MAX_ORDEN_MENU);
    assert.deepEqual(parsePortalOrdenMenu(["x".repeat(500), "ok"]), ["ok"]);
  });
  it("el esquema rechaza lo que el parser tolera", () => {
    assert.equal(portalOrdenMenuSchema.safeParse(["a", "b"]).success, true);
    assert.equal(portalOrdenMenuSchema.safeParse([]).success, true);
    assert.equal(portalOrdenMenuSchema.safeParse([1]).success, false);
    assert.equal(portalOrdenMenuSchema.safeParse(["x".repeat(81)]).success, false);
    assert.equal(portalOrdenMenuSchema.safeParse(Array.from({ length: MAX_ORDEN_MENU + 1 }, (_, i) => `k${i}`)).success, false);
  });
});

describe("portal_orden_menu: aplicar el orden", () => {
  const natural = g("promos", "pizzas", "empanadas", "postres", "bebidas");

  it("lista vacía deja el orden natural", () => {
    assert.deepEqual(keys(applyGroupOrder(natural, [])), keys(natural));
  });
  it("orden completo guardado", () => {
    const order = ["bebidas", "pizzas", "promos", "postres", "empanadas"];
    assert.deepEqual(keys(applyGroupOrder(natural, order)), order);
  });
  it("orden parcial: los no listados se intercalan según su lugar natural", () => {
    assert.deepEqual(keys(applyGroupOrder(natural, ["bebidas", "pizzas"])), ["promos", "bebidas", "pizzas", "empanadas", "postres"]);
    assert.deepEqual(keys(applyGroupOrder(natural, ["pizzas", "bebidas"])), ["promos", "pizzas", "empanadas", "postres", "bebidas"]);
  });
  it("un grupo nuevo no queda detrás de bebidas si el orden guardado respeta el natural", () => {
    const out = keys(applyGroupOrder(natural, ["promos", "pizzas", "empanadas", "bebidas"]));
    assert.deepEqual(out, ["promos", "pizzas", "empanadas", "postres", "bebidas"]);
  });
  it("un grupo nuevo sin predecesor guardado va al principio", () => {
    assert.deepEqual(keys(applyGroupOrder(g("promos", "pizzas"), ["pizzas"])), ["promos", "pizzas"]);
  });
  it("keys desconocidas se ignoran", () => {
    assert.deepEqual(keys(applyGroupOrder(natural, ["nada", "bebidas", "otra"])), ["promos", "pizzas", "empanadas", "postres", "bebidas"]);
  });
  it("no muta las entradas", () => {
    const order = ["bebidas", "pizzas"];
    const copy = [...natural];
    applyGroupOrder(natural, order);
    assert.deepEqual(natural, copy);
    assert.deepEqual(order, ["bebidas", "pizzas"]);
  });
});

describe("portal_orden_menu: groupProducts", () => {
  const cats = new Map([["c1", "Promos"], ["c2", "Bebidas"], ["c3", "Platos Principales"]]);
  const prods = [
    { name: "Coca", category_id: "c2" },
    { name: "Pizza Muzza", category_id: "c3" },
    { name: "2x1", category_id: "c1" },
  ];
  it("sin orden se mantiene el natural", () => {
    assert.deepEqual(groupProducts(prods, cats).map((x) => x.key), ["promos", "pizzas", "bebidas"]);
    assert.deepEqual(groupProducts(prods, cats, []).map((x) => x.key), ["promos", "pizzas", "bebidas"]);
  });
  it("con orden guardado lo aplica", () => {
    assert.deepEqual(groupProducts(prods, cats, ["bebidas", "promos", "pizzas"]).map((x) => x.key), ["bebidas", "promos", "pizzas"]);
  });
});

describe("portal_orden_menu: permisos de /api/config", () => {
  it("se escribe con el permiso de promos", () => {
    const access = (perm: string) => P.staffAccessOf({ staff_role: "cajero", permissions: JSON.stringify({ "configuracion.promos": perm }) });
    assert.equal(P.canWriteConfigKeys(access("edit"), ["portal_orden_menu"]), true);
    assert.equal(P.canWriteConfigKeys(access("view"), ["portal_orden_menu"]), false);
    assert.equal(P.canWriteConfigKeys(access("none"), ["portal_orden_menu"]), false);
  });
});
