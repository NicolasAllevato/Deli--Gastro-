import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { categoryRank, groupProducts, menuGroup, RANK, sortCategories } from "../src/lib/catalog/category-order.ts";

describe("category-order", () => {
  it("rangos por categoría con tildes y mayúsculas", () => {
    assert.equal(categoryRank("Promos"), RANK.promos);
    assert.equal(categoryRank("Bebidas"), RANK.bebidas);
    assert.equal(categoryRank("Postres"), RANK.postres);
    assert.equal(categoryRank("Cafetería"), RANK.cafeteria);
    assert.equal(categoryRank("Platos Principales"), RANK.platos);
    assert.equal(categoryRank("Cosas raras"), RANK.resto);
  });

  it("sortCategories es estable y deja bebidas al final", () => {
    const out = sortCategories([{ name: "Bebidas" }, { name: "Zeta" }, { name: "Alfa" }, { name: "Promos" }]);
    assert.deepEqual(out.map((c) => c.name), ["Promos", "Zeta", "Alfa", "Bebidas"]);
  });

  it("clasifica productos de Platos Principales por nombre", () => {
    const g = (n: string) => menuGroup(n, "Platos Principales").label;
    assert.equal(g("Grande de muzzarella"), "Pizzas");
    for (const n of ["Grande Napolitana", "Grande Cuatro quesos", "Grande espinaca y salsa blanca", "Porcion de cancha", "Grande Primavera", "Pizza Margarita"]) assert.equal(g(n), "Pizzas", n);
    assert.equal(g("Docena de empanadas"), "Empanadas");
    assert.equal(g("Menu ejecutivo"), "Platos Principales");
    assert.equal(g("Milanesa napolitana"), "Platos Principales");
    assert.equal(g("Porcion de papas fritas"), "Platos Principales");
    assert.equal(g("Porcion Muzzarella"), "Pizzas");
    assert.equal(g("Faina"), "Fainá");
    assert.equal(g("Faina Calabresa"), "Fainá");
    assert.equal(g("Faina Gambeta"), "Fainá");
    assert.equal(g("Empanada de carne"), "Empanadas");
    assert.equal(g("Milanesa con papas"), "Platos Principales");
  });

  it("las demás categorías usan su nombre", () => {
    assert.equal(menuGroup("Pizza especial", "Promos").label, "Promos");
    assert.equal(menuGroup("Flan", "Postres").rank, RANK.postres);
    assert.equal(menuGroup("Sin cat", null).label, "Otros");
  });

  it("groupProducts ordena grupos: pizzas, empanadas, fainá, otros platos, bebidas al final", () => {
    const cats = new Map([["1", "Platos Principales"], ["2", "Bebidas"], ["3", "Promos"]]);
    const mk = (id: string, name: string, c: string | null) => ({ id, name, category_id: c });
    const groups = groupProducts(
      [mk("a", "Coca", "2"), mk("b", "Faina", "1"), mk("c", "Empanada de carne", "1"), mk("d", "Grande de muzzarella", "1"), mk("e", "Milanesa", "1"), mk("f", "Combo", "3"), mk("g", "Suelto", null)],
      cats,
    );
    assert.deepEqual(groups.map((x) => x.label), ["Promos", "Pizzas", "Empanadas", "Fainá", "Platos Principales", "Otros", "Bebidas"]);
  });
});

import { pickSuggestions, suggestionKind, type Suggestion } from "../src/lib/catalog/category-order.ts";

describe("sugerencias del carrito", () => {
  const s = (id: string, kind: Suggestion["kind"]): Suggestion => ({ id, name: id, price: 1, image_url: "", kind });
  const all = [s("coca", "drink"), s("agua", "drink"), s("flan", "dessert"), s("helado", "dessert")];

  it("detecta bebidas y postres por categoría", () => {
    assert.equal(suggestionKind("Bebidas"), "drink");
    assert.equal(suggestionKind("Postres"), "dessert");
    assert.equal(suggestionKind("Platos Principales"), null);
  });

  it("excluye lo que ya está en el carrito y prioriza lo que falta", () => {
    const out = pickSuggestions(all, [{ id: "coca" }]);
    assert.deepEqual(out.map((x) => x.id), ["flan", "helado", "agua"]);
    const out2 = pickSuggestions(all, [{ id: "flan" }]);
    assert.deepEqual(out2.map((x) => x.id), ["coca", "agua", "helado"]);
  });

  it("respeta el límite y devuelve vacío sin candidatos", () => {
    assert.equal(pickSuggestions(all, [], 2).length, 2);
    assert.deepEqual(pickSuggestions([], []), []);
  });
});
