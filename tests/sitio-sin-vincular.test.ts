import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import "./helpers/alias.ts";

const { unlinkedVisible } = await import("../src/lib/gambeta/unlinked.ts");
const { staffAccessDenial } = await import("../src/lib/auth/staff-guard.ts");

const product = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id, name, priceCents: 150_000, imageUrl: "", isActive: true, showInSite: true, categoryName: "Bebidas", ...over,
});

describe("unlinkedVisible (puro)", () => {
  it("separa promos de productos, en pesos y por nombre", () => {
    const r = unlinkedVisible(
      [
        product("b", "Gaseosa de prueba"),
        product("a", "Agua de prueba", { priceCents: 100_050 }),
        product("p", "Promo inventada", { categoryName: "Promos" }),
      ],
      [],
    );
    assert.deepEqual(r.promos, [{ appProductId: "p", name: "Promo inventada", price: 1500 }]);
    assert.deepEqual(r.products.map((x) => [x.appProductId, x.price]), [["a", 1000.5], ["b", 1500]]);
  });

  it("descarta inactivos, ocultos, sin precio y vinculados", () => {
    const r = unlinkedVisible(
      [
        product("a", "Inactivo", { isActive: false }),
        product("b", "Oculto", { showInSite: false }),
        product("c", "Sin precio", { priceCents: 0 }),
        product("d", "Ya vinculado"),
        product("e", "Promo vinculada", { categoryName: "Promos" }),
      ],
      [{ appProductId: "d" }, { appProductId: "e" }],
    );
    assert.deepEqual(r, { promos: [], products: [] });
  });
});

describe("ruta de pendientes: solo dueño", () => {
  const req = { url: "https://app.example/api/admin/sitio/sin-vincular", method: "GET" };

  it("gerente y cajero no pasan; el dueño sí", () => {
    for (const role of ["gerente", "cajero"]) {
      const meta = { staff_role: role, permissions: JSON.stringify({ configuracion: "edit" }) };
      assert.ok(staffAccessDenial(meta, req), role);
    }
    assert.equal(staffAccessDenial({ staff_role: "admin" }, req), null);
  });

  it("la ruta pasa por guard antes de leer y no escribe", () => {
    const src = readFileSync(new URL("../src/app/api/admin/sitio/sin-vincular/route.ts", import.meta.url), "utf8");
    assert.ok(src.indexOf("guard(req, 60)") > 0 && src.indexOf("guard(req, 60)") < src.indexOf("listLinks("));
    assert.ok(!/export async function (POST|PUT|PATCH|DELETE)/.test(src));
  });
});
