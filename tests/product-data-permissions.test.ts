/** /api/products: quien llega solo por Promos del día no crea, borra ni edita datos de productos; sí lee y cambia la visibilidad. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import "./helpers/alias.ts";

const P = await import("../src/lib/auth/permissions.ts");
const { productDataDenial, staffAccessDenial, PRODUCT_DATA_FORBIDDEN_MESSAGE } = await import("../src/lib/auth/staff-guard.ts");

const meta = (staff_role: string, permissions: Record<string, unknown>) => ({ staff_role, permissions: JSON.stringify(permissions) });
const onlyPromos = meta("gerente", { catalogo: "none", configuracion: "none", "configuracion.promos": "edit" });
const req = (method: string) => ({ url: "https://x.test/api/products", method });

describe("datos de producto por permiso", () => {
  it("solo Promos del día: no puede tocar datos", () => {
    assert.equal(productDataDenial(onlyPromos), PRODUCT_DATA_FORBIDDEN_MESSAGE);
  });

  it("solo Promos del día: la ruta sigue habilitada para leer y para el cambio masivo (el servidor lo separa)", () => {
    assert.equal(staffAccessDenial(onlyPromos, req("GET")), null);
    assert.equal(staffAccessDenial(onlyPromos, req("PATCH")), null);
  });

  it("Catálogo › Productos en editar puede", () => {
    assert.equal(productDataDenial(meta("gerente", { catalogo: "none", "catalogo.productos": "edit" })), null);
  });

  it("Configuración › Carta en editar puede", () => {
    assert.equal(productDataDenial(meta("gerente", { configuracion: "none", "configuracion.carta": "edit" })), null);
  });

  it("Productos solo en ver, más Promos en editar: sigue sin poder", () => {
    const m = meta("gerente", { catalogo: "none", "catalogo.productos": "view", "configuracion.promos": "edit" });
    assert.equal(productDataDenial(m), PRODUCT_DATA_FORBIDDEN_MESSAGE);
  });

  it("el dueño y la sesión sin staff_role pasan", () => {
    assert.equal(productDataDenial({ staff_role: "admin" }), null);
    assert.equal(productDataDenial({}), null);
    assert.equal(productDataDenial(null), null);
  });

  it("canEditProductData coincide con la regla", () => {
    assert.equal(P.canEditProductData(P.staffAccessOf(onlyPromos)), false);
  });
});

describe("la ruta aplica el control en el servidor", () => {
  const src = readFileSync(new URL("../src/app/api/products/route.ts", import.meta.url), "utf8");
  const section = (name: string) => src.slice(src.indexOf(`export async function ${name}`));

  it("POST, DELETE y el PATCH de datos lo piden; GET y el cambio masivo no", () => {
    assert.match(section("POST").split("export async function PATCH")[0], /denyProductData/);
    const patch = section("PATCH").split("async function patchMany")[0];
    assert.ok(patch.indexOf("patchMany(raw") < patch.indexOf("denyProductData"), "el masivo sale antes del control");
    assert.match(section("DELETE"), /denyProductData/);
    assert.doesNotMatch(section("GET").split("export async function POST")[0], /denyProductData/);
  });
});
