import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { MAX_DESTACADOS, parsePortalDestacados, pickFeatured, portalDestacadosSchema } from "../src/lib/portal-destacados.ts";
const P = await import("../src/lib/auth/permissions.ts");

const id = (n: number) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const prod = (n: number, price: number) => ({ id: id(n), price });
const catalog = [prod(1, 100), prod(2, 300), prod(3, 200)];

describe("portal_destacados: schema", () => {
  it("acepta etiqueta y hasta 6 uuids", () => {
    assert.equal(portalDestacadosSchema.safeParse({ etiqueta: "Del chef", productos: [id(1)] }).success, true);
    assert.equal(portalDestacadosSchema.safeParse({ etiqueta: "x", productos: [] }).success, true);
  });
  it("rechaza etiqueta vacía o larga, ids no uuid y más de 6", () => {
    assert.equal(portalDestacadosSchema.safeParse({ etiqueta: "  ", productos: [] }).success, false);
    assert.equal(portalDestacadosSchema.safeParse({ etiqueta: "x".repeat(31), productos: [] }).success, false);
    assert.equal(portalDestacadosSchema.safeParse({ etiqueta: "a", productos: ["nope"] }).success, false);
    const siete = Array.from({ length: MAX_DESTACADOS + 1 }, (_, i) => id(i + 1));
    assert.equal(portalDestacadosSchema.safeParse({ etiqueta: "a", productos: siete }).success, false);
  });
  it("parse cae al valor por defecto si lo guardado es inválido", () => {
    assert.deepEqual(parsePortalDestacados(undefined), { etiqueta: "Especial del chef", productos: [] });
    assert.deepEqual(parsePortalDestacados({ etiqueta: "", productos: [] }).productos, []);
  });
});

describe("portal_destacados: selección", () => {
  it("respeta el orden configurado", () => {
    assert.deepEqual(pickFeatured([id(3), id(1)], catalog).map((p) => p.id), [id(3), id(1)]);
  });
  it("descarta ids no disponibles y repetidos", () => {
    assert.deepEqual(pickFeatured([id(9), id(1), id(1)], catalog).map((p) => p.id), [id(1)]);
  });
  it("sin configurados o sin válidos cae al más caro", () => {
    assert.deepEqual(pickFeatured([], catalog).map((p) => p.id), [id(2)]);
    assert.deepEqual(pickFeatured([id(9)], catalog).map((p) => p.id), [id(2)]);
    assert.deepEqual(pickFeatured([], []), []);
  });
});

describe("portal_destacados: permisos de /api/config", () => {
  it("se escribe con el permiso de promos", () => {
    const access = (perm: string) => P.staffAccessOf({ staff_role: "cajero", permissions: JSON.stringify({ "configuracion.promos": perm }) });
    assert.equal(P.canWriteConfigKeys(access("edit"), ["portal_destacados"]), true);
    assert.equal(P.canWriteConfigKeys(access("none"), ["portal_destacados"]), false);
  });
});
