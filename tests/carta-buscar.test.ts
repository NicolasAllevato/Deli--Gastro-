/** Buscador de idiomas del admin: sin tildes ni mayúsculas y en los tres idiomas. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { filaCoincide, normalizarBusqueda } from "../src/lib/carta/buscar.ts";

const fila = { texto: "Jamón y morrón", en: "Ham and roasted red pepper", pt: "Presunto e pimentão vermelho" };

describe("normalizarBusqueda", () => {
  it("saca tildes y mayúsculas y colapsa espacios", () => {
    assert.equal(normalizarBusqueda("  JAMÓN   y  Morrón "), "jamon y morron");
    assert.equal(normalizarBusqueda("Pimentão"), "pimentao");
  });
});

describe("filaCoincide", () => {
  it("busca en español, inglés y portugués", () => {
    assert.ok(filaCoincide(fila, "jamon"));
    assert.ok(filaCoincide(fila, "ROASTED"));
    assert.ok(filaCoincide(fila, "pimentao"));
    assert.ok(!filaCoincide(fila, "muzzarella"));
  });
  it("una consulta vacía deja pasar todo", () => {
    assert.ok(filaCoincide(fila, ""));
    assert.ok(filaCoincide(fila, "   "));
  });
});
