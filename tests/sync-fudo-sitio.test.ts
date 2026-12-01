/**
 * Fudo -> app -> sitio: visibilidad separada (show_in_site), tope de desactivaciones compartido con aviso y
 * aplicación manual, aviso del Worker a la app y sync de catálogo idempotente.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTestDb } from "./helpers/sqlite-d1.ts";
import { systemActor } from "../src/lib/data/actor.ts";

const { catalogSchema, promotionsSchema } = await import("../src/lib/gambeta/schemas.ts");
const publishPlan = await import("../src/lib/gambeta/publish-plan.ts");
const { planPublish } = publishPlan;
const { runPublish } = await import("../src/lib/gambeta/publish.ts");
const { createPublishStore } = await import("../src/lib/data/site-publish.ts");
const { MAX_DEACTIVATION_RATIO } = await import("../src/lib/shared/deactivation-guard.ts");
const catalog = await import("../workers/fudo-gateway/src/catalog.ts");
const { notifyApp, buildDetail, CATALOG_SYNCED_PATH } = await import("../workers/fudo-gateway/src/catalog-sync.ts");
const { hmacHex } = await import("../workers/fudo-gateway/src/signature.ts");
const { updateProduct, createProduct } = await import("../src/lib/data/catalog-admin.ts");

const siteOf = (n: number, active = true) =>
  catalogSchema.parse([
    {
      id: "c", name: "Cat", channel_visibility: "ambos", active: true,
      products: Array.from({ length: n }, (_, i) => ({ id: `s${i}`, name: `Prod ${i}`, active, variants: [], prices: [] })),
    },
  ]);
const noPromos = promotionsSchema.parse([]);
// Con foto: sin foto el sitio oculta el producto (regla de fotos obligatorias).
const PHOTO = "https://pub-app.r2.dev/products/a.jpg";
const app = (i: number, extra: Partial<{ isActive: boolean; showInSite: boolean }> = {}) => ({
  id: `a${i}`, name: `Prod ${i}`, priceCents: 0, imageUrl: PHOTO, isActive: extra.isActive ?? true, showInSite: extra.showInSite,
});
const link = (i: number) => ({ appProductId: `a${i}`, siteId: `s${i}`, siteVariantId: null, kind: "product" as const, pushedImageUrl: PHOTO });

describe("límite compartido", () => {
  it("el sitio usa la misma constante que el sync de Fudo (50 %)", () => {
    assert.equal(MAX_DEACTIVATION_RATIO, 0.5);
    assert.equal(publishPlan.MAX_DEACTIVATION_RATIO, MAX_DEACTIVATION_RATIO);
    assert.equal(catalog.GUARD_MIN_COVERAGE, 1 - MAX_DEACTIVATION_RATIO);
  });
});

describe("show_in_site en el plan del sitio", () => {
  it("un producto activo en Fudo pero con show_in_site apagado se oculta en el sitio", () => {
    const { ops } = planPublish({ appProducts: [app(0, { showInSite: false }), app(1), app(2)], links: [link(0), link(1), link(2)], catalog: siteOf(3), promotions: noPromos });
    assert.equal(ops.length, 1);
    assert.equal(ops[0].siteId, "s0");
    assert.equal(ops[0].body.active, false);
  });

  it("show_in_site prendido (o ausente) mantiene el estado de Fudo", () => {
    const on = planPublish({ appProducts: [app(0, { showInSite: true })], links: [link(0)], catalog: siteOf(1), promotions: noPromos });
    assert.equal(on.ops.length, 0);
    const off = planPublish({ appProducts: [app(0, { isActive: false, showInSite: true }), app(1), app(2)], links: [link(0), link(1), link(2)], catalog: siteOf(3), promotions: noPromos });
    assert.equal(off.ops[0].body.active, false);
  });

  it("show_in_site prendido NO muestra un producto que Fudo desactivó", () => {
    const { ops } = planPublish({ appProducts: [app(0, { isActive: false, showInSite: true })], links: [link(0)], catalog: siteOf(1, false), promotions: noPromos });
    assert.equal(ops.length, 0);
  });

  it("volver a prender show_in_site vuelve a mostrar el producto", () => {
    const { ops } = planPublish({ appProducts: [app(0, { showInSite: true })], links: [link(0)], catalog: siteOf(1, false), promotions: noPromos });
    assert.equal(ops[0].body.active, true);
  });
});

describe("tope de desactivaciones: aviso y aplicación manual", () => {
  const apps = (n: number) => Array.from({ length: n }, (_, i) => app(i, { isActive: false }));
  const links = (n: number) => Array.from({ length: n }, (_, i) => link(i));

  it("hasta el 50 % se aplica sin frenar (antes el sitio frenaba desde el 30 %)", () => {
    const plan = planPublish({ appProducts: apps(5), links: links(5), catalog: siteOf(10), promotions: noPromos });
    assert.equal(plan.ops.length, 5);
    assert.equal(plan.blocked.length, 0);
  });

  it("más del 50 % se frena y se informa la lista de productos frenados", () => {
    const plan = planPublish({ appProducts: apps(6), links: links(6), catalog: siteOf(10), promotions: noPromos });
    assert.equal(plan.ops.length, 0);
    assert.equal(plan.blocked.length, 6);
    assert.deepEqual(plan.blocked.map((b) => b.name).slice(0, 2), ["Prod 0", "Prod 1"]);
    assert.match(plan.warnings[0], /Se frenaron 6 desactivaciones.*50 %/);
  });

  it("con allowMassDeactivation las bajas frenadas se aplican", () => {
    const plan = planPublish({ appProducts: apps(6), links: links(6), catalog: siteOf(10), promotions: noPromos, allowMassDeactivation: true });
    assert.equal(plan.ops.length, 6);
    assert.equal(plan.blocked.length, 0);
    assert.ok(plan.ops.every((o) => o.body.active === false));
  });

  it("runPublish deja las bajas frenadas en el resumen y las aplica solo con la confirmación", async () => {
    const db = createTestDb();
    const actor = systemActor("test");
    const store = createPublishStore(db, actor);
    const puts: Array<{ id: string; body: Record<string, unknown> }> = [];
    const client = {
      hasKey: true,
      getCatalog: async () => siteOf(10),
      getPromotions: async () => noPromos,
      putProduct: async (id: string, body: Record<string, unknown>) => { puts.push({ id, body }); },
    };
    for (let i = 0; i < 6; i++) {
      db.raw.prepare("INSERT INTO products (id, name, price_cents, is_active) VALUES (?, ?, 100, 0)").run(`a${i}`, `Prod ${i}`);
      db.raw.prepare("INSERT INTO site_links (app_product_id, kind, site_id, linked_at) VALUES (?, 'product', ?, '2026-11-29T00:00:00Z')").run(`a${i}`, `s${i}`);
    }
    const deps = { store, client: client as never, publicBaseUrl: undefined };
    const first = await runPublish(deps, { trigger: "manual" });
    assert.ok(first.status === "ok");
    assert.equal(puts.filter((p) => p.body.active === false).length, 0);
    assert.equal(first.summary.blockedCount, 6);
    assert.equal(first.summary.blocked?.[0].name, "Prod 0");
    const second = await runPublish(deps, { trigger: "manual", allowMassDeactivation: true });
    assert.ok(second.status === "ok");
    assert.equal(puts.filter((p) => p.body.active === false).length, 6);
  });
});

describe("show_in_site en la base", () => {
  it("el store lee show_in_site y el admin lo edita aunque el producto venga de Fudo", async () => {
    const db = createTestDb();
    const actor = systemActor("test");
    db.raw.prepare("INSERT INTO products (id, name, price_cents, is_active, fudo_id) VALUES ('p1', 'Muzza', 100, 1, 7)").run();
    const store = createPublishStore(db, actor);
    assert.equal((await store.listAppProducts())[0].showInSite, true);
    const r = await updateProduct(db, actor, "p1", { show_in_site: false, name: "Otro", price: 5 });
    assert.equal(r.status, "ok");
    if (r.status === "ok") {
      assert.equal(r.row.show_in_site, false);
      assert.deepEqual(r.ignored.sort(), ["name", "price"]);
    }
    assert.equal((await store.listAppProducts())[0].showInSite, false);
    assert.equal((await store.getAppProduct("p1"))?.showInSite, false);
  });

  it("un producto nuevo se muestra en el sitio por defecto", async () => {
    const db = createTestDb();
    const actor = systemActor("test");
    const made = await createProduct(db, actor, "n1", { name: "N", description: "", price: 1, image_url: "", category_id: null, is_active: true, points_per_100: null });
    assert.equal(made.show_in_site, true);
  });
});

describe("sync de catálogo: idempotencia y bitácora", () => {
  const cat = { id: "cat-1", name: "Pizzas", fudo_id: 1 };
  const existing = (over: Partial<{ price: number; name: string; is_active: boolean }> = {}) => ({
    id: "p1", name: "Muzza", fudo_id: 10, price: 9500, is_active: true, category_id: "cat-1", ...over,
  });
  const fudo = (over: Partial<{ id: number; price: number | null; name: string; active: boolean }> = {}): ReturnType<typeof catalog.parseFudoProducts>[number] => ({
    id: 10, name: "Muzza", price: 9500, active: true, categoryId: 1, ...over,
  });
  const run = (fudoProducts: ReturnType<typeof fudo>[], products = [existing()]) =>
    catalog.planCatalogSync({ fudoCategories: [{ id: 1, name: "Pizzas" }], fudoProducts, categories: [cat], products });

  it("un producto sin cambios reales no se reescribe, aunque el precio tenga decimales raros", () => {
    for (const price of [9500, 1999.9, 1234.56, 0.1 + 0.2, 48600.004]) {
      const cents = Math.round(price * 100);
      const stored = cents / 100; // lo que devuelve D1 tras el viaje en centavos
      const [parsed] = catalog.parseFudoProducts([{ id: 10, name: "Muzza", price, active: true, productCategoryId: 1 }]);
      const plan = run([parsed], [existing({ price: stored })]);
      assert.equal(plan.productUpdates.length, 0, `precio ${price}`);
    }
  });

  it("un id repetido en el listado de Fudo (páginas que se pisan) no genera dos escrituras", () => {
    const plan = run([fudo({ price: 9800 }), fudo({ price: 9800 })]);
    assert.equal(plan.productUpdates.length, 1);
  });

  it("registra qué cambió en el producto actualizado", () => {
    const plan = run([fudo({ price: 10000 })]);
    assert.equal(plan.productUpdates.length, 1);
    assert.match(plan.updateDetails[0], /Muzza: precio 9500 -> 10000/);
  });

  it("al frenarse las bajas guarda los nombres de los productos frenados", () => {
    const products = [1, 2, 3, 4, 5, 6].map((i) => ({ id: `p${i}`, name: `P${i}`, fudo_id: 100 + i, price: 100, is_active: true, category_id: null }));
    const plan = catalog.planCatalogSync({ fudoCategories: [], fudoProducts: [fudo({ id: 101, name: "P1", price: 100 })], categories: [], products });
    assert.equal(plan.deactivate.length, 0);
    assert.equal(plan.deactivationBlocked, 5);
    assert.deepEqual(plan.blockedNames, ["P2", "P3", "P4", "P5", "P6"]);
  });

  it("buildDetail entra siempre en la columna y es JSON válido", () => {
    assert.equal(buildDetail([], []), null);
    const big = Array.from({ length: 80 }, (_, i) => `Producto numero ${i} con un nombre bastante largo para llenar espacio: precio 1 -> 2`);
    const detail = buildDetail(big, big)!;
    assert.ok(detail.length <= 1800);
    assert.ok(Array.isArray(JSON.parse(detail).updated));
  });
});

describe("aviso del Worker a la app al terminar el sync", () => {
  it("manda un POST firmado con el secreto compartido a la ruta de la app", async () => {
    let seen: { url: string; headers: Record<string, string>; body: string } | null = null;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen = { url, headers: init.headers as Record<string, string>, body: String(init.body) };
      return new Response("{}", { status: 202 });
    }) as unknown as typeof fetch;
    const ok = await notifyApp({ APP_URL: "https://app.test/", FUDO_GATEWAY_SECRET: "s3cret" }, fetchImpl);
    assert.equal(ok, true);
    assert.equal(seen!.url, `https://app.test${CATALOG_SYNCED_PATH}`);
    assert.equal(seen!.headers["x-gateway-signature"], await hmacHex(seen!.body, "s3cret"));
    assert.equal(JSON.parse(seen!.body).event, "catalog-synced");
  });

  it("si la app falla o no responde, no lanza (el sync sigue)", async () => {
    const boom = (async () => { throw new Error("red caída"); }) as unknown as typeof fetch;
    assert.equal(await notifyApp({ APP_URL: "https://app.test", FUDO_GATEWAY_SECRET: "x" }, boom), false);
    const err = (async () => new Response("no", { status: 500 })) as unknown as typeof fetch;
    assert.equal(await notifyApp({ APP_URL: "https://app.test", FUDO_GATEWAY_SECRET: "x" }, err), false);
    assert.equal(await notifyApp({ APP_URL: "", FUDO_GATEWAY_SECRET: "x" }, boom), false);
  });
});
