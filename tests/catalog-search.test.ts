import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { matchesSearch, normalizeSearch } from "../src/lib/catalog/search.ts";

describe("normalizeSearch", () => {
  it("quita tildes, pasa a minúsculas y colapsa espacios", () => {
    assert.equal(normalizeSearch("  Muzzarella   ÁÉÍÓÚ Ñandú "), "muzzarella aeiou nandu");
  });
  it("tolera null y undefined", () => {
    assert.equal(normalizeSearch(null), "");
    assert.equal(normalizeSearch(undefined), "");
  });
});

describe("matchesSearch", () => {
  it("ignora mayúsculas y tildes", () => {
    assert.equal(matchesSearch("Empanada de Jamón", "jamon"), true);
    assert.equal(matchesSearch("Empanada de Jamon", "JAMÓN"), true);
  });
  it("consulta vacía o de espacios coincide con todo", () => {
    assert.equal(matchesSearch("Cualquiera", ""), true);
    assert.equal(matchesSearch("Cualquiera", "   "), true);
  });
  it("no coincide si no está contenido", () => {
    assert.equal(matchesSearch("Cerveza", "pizza"), false);
  });
});
