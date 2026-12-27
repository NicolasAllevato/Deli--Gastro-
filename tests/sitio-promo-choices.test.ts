/** `choices` de las promos del sitio: qué grupos salen de los de la app, y cuándo se publica o no. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { buildModifierCatalog } from "../src/lib/order-options.ts";
import { choicesFromCatalog, describeChoices, parseSiteChoices, sameChoices } from "../src/lib/gambeta/promo-choices.ts";
import { planPublish } from "../src/lib/gambeta/publish-plan.ts";
import { FIXTURE_GROUPS, FIXTURE_LINKS, FIXTURE_PRODUCTS, FIXTURE_SITE_PROMOS } from "./helpers/site-data.ts";

const catalog = buildModifierCatalog({
  groups: FIXTURE_GROUPS.groups.map((g) => ({ fudo_id: g.fudo_id, name: g.name, min_qty: g.min, max_qty: g.max })),
  options: FIXTURE_GROUPS.options.map((o) => ({ ...o, price_cents: 0, is_active: 1 })),
  productGroups: FIXTURE_GROUPS.productGroups,
});

describe("grupos que se publican como choices", () => {
  it("Bombazo: bebidas (2) y empanadas (6) con los ids de la app y sin el «($0)»", () => {
    const choices = choicesFromCatalog(catalog, 86)!;
    assert.deepEqual(choices.map((c) => [c.name, c.quantity]), [["Bebidas", 2], ["Empanadas", 6]]);
    assert.deepEqual(choices[0]!.options.map((o) => o.name), ["Stella Artois (Lata Zero)", "Quilmes (Lata Zero 473)", "Pepsi (Lata)", "Pepsi Black (Lata)", "Seven Up", "Seven Free"]);
    assert.ok(choices.every((c) => Number.isInteger(c.id) && c.options.every((o) => Number.isInteger(o.id))));
  });

  it("las 6 promos con el grupo «bebidas promo» de Fudo publican «Bebidas» (2) con sus 6 opciones", () => {
    for (const fudo of [87, 88, 90, 91, 93, 96]) {
      const [drinks, ...rest] = choicesFromCatalog(catalog, fudo)!;
      assert.equal(rest.length, 0);
      assert.deepEqual([drinks!.name, drinks!.quantity], ["Bebidas", 2]);
      assert.deepEqual(drinks!.options.map((o) => o.name), ["Pepsi (Lata)", "Pepsi Black (Lata)", "Seven Up", "Seven Free", "Stella Artois (Lata Zero)", "Quilmes (Lata Zero 473)"]);
    }
  });

  it("una promo sin grupos no publica nada", () => {
    assert.equal(choicesFromCatalog(catalog, 134), null);
  });

  it("un grupo ambiguo (mínimo distinto del máximo, o sin cantidad) no se publica; los demás sí", () => {
    const mixed = buildModifierCatalog({
      groups: [{ fudo_id: 1, name: "Bebida", min_qty: 1, max_qty: 1 }, { fudo_id: 2, name: "Extras", min_qty: 0, max_qty: 3 }, { fudo_id: 3, name: "Salsa", min_qty: null, max_qty: null }],
      options: [{ fudo_id: 10, group_fudo_id: 1, product_fudo_id: 1, name: "Coca", price_cents: 0, is_active: 1 }, { fudo_id: 11, group_fudo_id: 2, product_fudo_id: 2, name: "Queso", price_cents: 0, is_active: 1 }, { fudo_id: 12, group_fudo_id: 3, product_fudo_id: 3, name: "Mayo", price_cents: 0, is_active: 1 }],
      productGroups: [{ product_fudo_id: 7, group_fudo_id: 1 }, { product_fudo_id: 7, group_fudo_id: 2 }, { product_fudo_id: 7, group_fudo_id: 3 }],
    });
    assert.deepEqual(choicesFromCatalog(mixed, 7)?.map((c) => c.name), ["Bebidas"]);
  });

  it("las opciones inactivas no salen y un grupo propio sin opciones activas no se publica", () => {
    const c = buildModifierCatalog({
      groups: [{ fudo_id: 1_000_000_001, name: "Gaseosa", min_qty: 1, max_qty: 1, custom: true }],
      options: [{ fudo_id: 1_000_000_002, group_fudo_id: 1_000_000_001, product_fudo_id: 1, name: "Coca", price_cents: 0, is_active: 0 }],
      productGroups: [{ product_fudo_id: 7, group_fudo_id: 1_000_000_001 }],
    });
    assert.equal(choicesFromCatalog(c, 7), null);
  });

  it("respeta los topes del contrato: cantidad 1 a 30, hasta 6 grupos y 40 opciones, nombres de hasta 80", () => {
    const groups = Array.from({ length: 8 }, (_, i) => ({ fudo_id: i + 1, name: "G".repeat(100), min_qty: 1, max_qty: 1 }));
    const options = groups.map((g) => ({ fudo_id: g.fudo_id * 100, group_fudo_id: g.fudo_id, product_fudo_id: 1, name: "O".repeat(120), price_cents: 0, is_active: 1 }));
    const c = buildModifierCatalog({ groups, options, productGroups: groups.map((g) => ({ product_fudo_id: 7, group_fudo_id: g.fudo_id })) });
    const out = choicesFromCatalog(c, 7)!;
    assert.equal(out.length, 6);
    assert.ok(out[0]!.name.length <= 80 && out[0]!.options[0]!.name.length <= 80);
    const big = buildModifierCatalog({ groups: [{ fudo_id: 1, name: "Muchas", min_qty: 31, max_qty: 31 }], options: [{ fudo_id: 2, group_fudo_id: 1, product_fudo_id: 1, name: "A", price_cents: 0, is_active: 1 }], productGroups: [{ product_fudo_id: 7, group_fudo_id: 1 }] });
    assert.equal(choicesFromCatalog(big, 7), null);
  });

  it("las 11 promos publicadas: 10 llevan grupos (4 propias del admin y 6 con «bebidas promo» de Fudo) y la de Michelob no", () => {
    const promos = FIXTURE_LINKS.filter((l) => l.kind === "promotion" && FIXTURE_SITE_PROMOS.some((p) => p.id === l.site_id));
    assert.equal(promos.length, 11);
    const withGroups = promos.filter((l) => choicesFromCatalog(catalog, FIXTURE_PRODUCTS.find((p) => p.id === l.app_product_id)!.fudo_id) !== null);
    assert.deepEqual(withGroups.map((l) => FIXTURE_PRODUCTS.find((p) => p.id === l.app_product_id)!.fudo_id).sort(), [86, 87, 88, 90, 91, 92, 93, 94, 95, 96]);
  });
});

describe("publicación", () => {
  const wanted = choicesFromCatalog(catalog, 86);
  const promo = FIXTURE_SITE_PROMOS[0]!;
  const link = FIXTURE_LINKS.find((l) => l.site_id === promo.id)!;
  const app = FIXTURE_PRODUCTS.find((p) => p.id === link.app_product_id)!;
  const input = (siteChoices: unknown, withChoices = true) => ({
    appProducts: [{ id: app.id, name: app.name, priceCents: app.price_cents, imageUrl: "", isActive: true }],
    links: [{ appProductId: app.id, kind: "promotion" as const, siteId: promo.id, siteVariantId: null, pushedImageUrl: null }],
    catalog: [],
    promotions: [{ id: promo.id, name: promo.name, price: app.price_cents / 100, channel: "ambos", active: true, items: [], ...(siteChoices === undefined ? {} : { choices: siteChoices }) }],
    ...(withChoices ? { promoChoices: new Map([[app.id, wanted]]) } : {}),
  });
  const bodies = (i: ReturnType<typeof input>) => planPublish(i as never).ops.map((o) => o.body);

  it("si el sitio devuelve choices distintos, los manda", () => {
    const [body] = bodies(input(null));
    assert.deepEqual(body?.choices, wanted);
  });

  it("si ya están iguales, no republica", () => {
    assert.deepEqual(bodies(input(JSON.parse(JSON.stringify(wanted)))), []);
  });

  it("si el sitio no devuelve el campo choices (versión vieja), no se manda", () => {
    assert.deepEqual(bodies(input(undefined)), []);
  });

  it("sin elecciones calculadas no toca nada", () => {
    assert.deepEqual(bodies(input(null, false)), []);
  });

  it("utilidades: leer, comparar y describir", () => {
    assert.equal(parseSiteChoices("x"), null);
    assert.ok(sameChoices(parseSiteChoices(JSON.parse(JSON.stringify(wanted))), wanted));
    assert.match(describeChoices(wanted), /2 de Bebidas, 6 de Empanadas/);
    assert.equal(describeChoices(null), "sin elecciones");
  });
});

describe("fuente de las elecciones", () => {
  it("un error al leer los vínculos se propaga: nunca se publica «sin elecciones» por una falla", async () => {
    const { promoChoicesSource } = await import("../src/lib/gambeta/promo-choices-server.ts");
    await assert.rejects(() => promoChoicesSource({ listLinks: async () => { throw new Error("D1 caído"); } }), /D1 caído/);
  });

  it("un error al leer los grupos de Fudo también se propaga (no se toma por «sin grupos»)", async () => {
    const { promoChoicesSource } = await import("../src/lib/gambeta/promo-choices-server.ts");
    const db = {
      from: (table: string) => ({
        select: () => ({ in: async () => (table === "products" ? { data: [{ id: "p1", fudo_id: 87 }], error: null } : { data: null, error: { message: "grupos caídos" } }) }),
      }),
    };
    await assert.rejects(() => promoChoicesSource({ listLinks: async () => [{ appProductId: "p1", kind: "promotion" }] }, db as never), /modificadores de Fudo/);
  });
});
