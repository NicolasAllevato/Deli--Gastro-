import { describe, it } from "node:test";
import assert from "node:assert/strict";

const E = await import("../src/lib/gambeta/producto-enlace.ts");

describe("enlace a un producto del sitio", () => {
  it("arma la URL con el parámetro y el ancla", () => {
    assert.equal(E.sitioProductoHref("0056e4ec-1"), "/admin/sitio?producto=0056e4ec-1#producto-0056e4ec-1");
  });

  it("codifica ids con caracteres especiales", () => {
    assert.equal(E.sitioProductoHref("a b&c"), "/admin/sitio?producto=a%20b%26c#producto-a%20b%26c");
  });

  it("sin id vuelve a la pantalla general", () => {
    assert.equal(E.sitioProductoHref(null), "/admin/sitio");
    assert.equal(E.sitioProductoHref("  "), "/admin/sitio");
  });

  it("lee el parámetro de un string o de URLSearchParams", () => {
    assert.equal(E.readProductoParam("?producto=abc"), "abc");
    assert.equal(E.readProductoParam(new URLSearchParams("producto=%20xyz%20")), "xyz");
    assert.equal(E.readProductoParam("?otro=1"), null);
    assert.equal(E.readProductoParam("?producto="), null);
    assert.equal(E.readProductoParam(null), null);
  });

  it("solo resuelve productos que existen en la carta", () => {
    const list = [{ siteId: "a" }, { siteId: "b" }];
    assert.deepEqual(E.resolveProductoTarget(list, "b"), { siteId: "b" });
    assert.equal(E.resolveProductoTarget(list, "zzz"), null);
    assert.equal(E.resolveProductoTarget(list, null), null);
  });

  it("el id del ancla coincide con el del enlace", () => {
    assert.equal(E.productoAnchorId("x1"), "producto-x1");
  });

  it("vincular un producto de la app: URL y lectura del parámetro", () => {
    assert.equal(E.vincularAppHref("p 1"), "/admin/sitio?vincular=p%201");
    assert.equal(E.readVincularParam("?vincular=abc"), "abc");
    assert.equal(E.readVincularParam(new URLSearchParams("vincular=")), null);
    assert.equal(E.vincularRowId("abc"), "vincular-abc");
  });

  it("vincular un producto del sitio sin par: producto, variante y promo", () => {
    assert.equal(E.vincularSitioHref({ kind: "product", siteId: "s1", variantId: "v1" }), "/admin/sitio?sitio=s1%3Av1");
    assert.equal(E.vincularSitioHref({ kind: "product", siteId: "s1", variantId: null }), "/admin/sitio?sitio=s1%3A");
    assert.equal(E.vincularSitioHref({ kind: "promotion", siteId: "m1", variantId: null }), "/admin/sitio?sitio=m%3Am1");
  });

  it("lee el parámetro sitio", () => {
    assert.deepEqual(E.readSitioParam("?sitio=s1%3Av1"), { kind: "product", siteId: "s1", variantId: "v1" });
    assert.deepEqual(E.readSitioParam("?sitio=s1%3A"), { kind: "product", siteId: "s1", variantId: null });
    assert.deepEqual(E.readSitioParam("?sitio=s1"), { kind: "product", siteId: "s1", variantId: null });
    assert.deepEqual(E.readSitioParam("?sitio=m%3Am1"), { kind: "promotion", siteId: "m1", variantId: null });
    assert.equal(E.readSitioParam("?sitio="), null);
    assert.equal(E.readSitioParam("?x=1"), null);
  });

  it("abrir un producto de la app en el catálogo", () => {
    assert.equal(E.productoAppHref("p1"), "/admin/productos?producto=p1");
    assert.equal(E.productoAppHref("a&b"), "/admin/productos?producto=a%26b");
  });

  it("sugiere los productos de nombre más parecido, sin importar tildes", () => {
    const apps = [{ id: "1", name: "Café Jarrito" }, { id: "2", name: "Cafe Doble cortado" }, { id: "3", name: "Café Pocillo" }, { id: "4", name: "Flan" }];
    assert.deepEqual([...E.idsWithSimilarName(apps, "Café jarrito cortado")!], ["1", "2"]);
    assert.equal(E.idsWithSimilarName(apps, "Tostado"), null);
    assert.equal(E.idsWithSimilarName(apps, ""), null);
  });

  it("el valor del selector de vínculos coincide con el del parámetro", () => {
    assert.equal(E.selectValueOf({ kind: "product", siteId: "s1", variantId: "v1" }), "p:s1:v1");
    assert.equal(E.selectValueOf({ kind: "product", siteId: "s1", variantId: null }), "p:s1:");
    assert.equal(E.selectValueOf({ kind: "promotion", siteId: "m1", variantId: null }), "m:m1");
  });
});
