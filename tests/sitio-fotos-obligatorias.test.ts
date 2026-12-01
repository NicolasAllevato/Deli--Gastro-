import { describe, it } from "node:test";
import assert from "node:assert/strict";

const { planPublish } = await import("../src/lib/gambeta/publish-plan.ts");
const { isBeverageCategory, photoAllowsShowing } = await import("../src/lib/gambeta/photo-rule.ts");
const { buildCreateBody } = await import("../src/lib/gambeta/create-product.ts");

const PHOTO = "https://pub-app.r2.dev/products/a.jpg";

const siteProduct = (id: string, active: boolean) => ({
  id, category_id: "c1", name: `Prod ${id}`, description: null, image_url: null, active, variants: [], prices: [{ id: "pr1", variant_id: null, channel: "delivery", amount: 1000, active: true }],
});
// Productos activos sin vínculo: evitan que el tope de desactivaciones frene la baja de prueba.
const FILLER = Array.from({ length: 20 }, (_, i) => siteProduct(`f${i}`, true));
const catalog = (name: string, products: ReturnType<typeof siteProduct>[]) =>
  [{ id: "c1", slug: null, name, subtitle: null, channel_visibility: "delivery", active: true, products: [...products, ...FILLER] }] as never;

const app = (over: Record<string, unknown> = {}) => ({ id: "a1", name: "Prod", priceCents: 100000, imageUrl: PHOTO, isActive: true, ...over });
const link = (appProductId = "a1", siteId = "p1") => ({ appProductId, kind: "product" as const, siteId, siteVariantId: null, pushedImageUrl: PHOTO });

describe("regla de fotos del sitio", () => {
  it("detecta categorías de bebidas por nombre", () => {
    for (const n of ["Cervezas y otras bebidas (salón)", "Bebidas", "Vinos", "Aguas", "Gaseosas", "Cervezas"]) assert.equal(isBeverageCategory(n), true, n);
    for (const n of ["Pizzas", "Empanadas", "Postres", "", null, undefined]) assert.equal(isBeverageCategory(n), false, String(n));
    assert.equal(photoAllowsShowing(false, "Pizzas", "Vinos"), true);
    assert.equal(photoAllowsShowing(true, "Pizzas"), true);
    assert.equal(photoAllowsShowing(false, "Pizzas", null), false);
  });

  it("oculta un producto activo sin foto y avisa en warnings", () => {
    const plan = planPublish({
      appProducts: [app({ imageUrl: "" })], links: [link()], catalog: catalog("Pizzas", [siteProduct("p1", true)]), promotions: [],
    });
    assert.equal(plan.ops.length, 1);
    assert.equal(plan.ops[0].body.active, false);
    assert.match(plan.ops[0].changes.join(" "), /Ocultar: Prod p1 \(sin foto\)/);
    assert.ok(plan.warnings.some((w) => /Prod p1.*sin foto|no tiene foto/.test(w)));
  });

  it("producto con foto sigue activo y sin avisos", () => {
    const plan = planPublish({ appProducts: [app()], links: [link()], catalog: catalog("Pizzas", [siteProduct("p1", true)]), promotions: [] });
    assert.equal(plan.ops.length, 0);
    assert.deepEqual(plan.warnings, []);
  });

  it("muestra un producto con foto que estaba oculto (vuelve a mostrarse)", () => {
    const plan = planPublish({ appProducts: [app()], links: [link()], catalog: catalog("Pizzas", [siteProduct("p1", false)]), promotions: [] });
    assert.equal(plan.ops[0].body.active, true);
  });

  it("bebida sin foto se muestra (categoría del sitio o de la app)", () => {
    const porSitio = planPublish({
      appProducts: [app({ imageUrl: "" })], links: [link()], catalog: catalog("Cervezas y otras bebidas (salón)", [siteProduct("p1", false)]), promotions: [],
    });
    assert.equal(porSitio.ops[0].body.active, true);
    assert.deepEqual(porSitio.warnings, []);
    const porApp = planPublish({
      appProducts: [app({ imageUrl: "", categoryName: "Vinos" })], links: [link()], catalog: catalog("Carta", [siteProduct("p1", false)]), promotions: [],
    });
    assert.equal(porApp.ops[0].body.active, true);
  });

  it("inactivo en Fudo sigue oculto aunque sea bebida con foto, y no avisa de foto", () => {
    const plan = planPublish({
      appProducts: [app({ isActive: false })], links: [link()], catalog: catalog("Bebidas", [siteProduct("p1", true)]), promotions: [],
    });
    assert.equal(plan.ops[0].body.active, false);
    assert.deepEqual(plan.warnings, []);
  });

  it("no toca precios al ocultar por falta de foto", () => {
    const plan = planPublish({
      appProducts: [app({ imageUrl: "" })], links: [link()], catalog: catalog("Pizzas", [siteProduct("p1", true)]), promotions: [],
    });
    assert.equal("prices" in plan.ops[0].body, false);
  });

  it("producto nuevo: sin foto se crea inactivo, con foto o bebida activo", () => {
    const cat = { id: "c1", channel_visibility: "ambos", name: "Pizzas" };
    assert.equal(buildCreateBody({ name: "Muzza", priceCents: 100000 }, cat).active, false);
    assert.equal(buildCreateBody({ name: "Muzza", priceCents: 100000 }, cat, "https://x/a.jpg").active, true);
    assert.equal(buildCreateBody({ name: "Birra", priceCents: 100000 }, { ...cat, name: "Cervezas" }).active, true);
    assert.equal(buildCreateBody({ name: "Birra", priceCents: 100000 }, cat, undefined, "Cervezas y otras bebidas").active, true);
  });
});
