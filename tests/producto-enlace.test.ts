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
});
