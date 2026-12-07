/**
 * Categorías y orden de la carta hacia el sitio: import, plan/diff, orden de productos sin tocar variantes/precios,
 * no publicar con tablas vacías, validación de la API e integración en runPublish con fetch inyectado.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createTestDb } from "./helpers/sqlite-d1.ts";
import { systemActor } from "../src/lib/data/actor.ts";
import { createPublishStore } from "../src/lib/data/site-publish.ts";
import { createSiteCategoriesStore } from "../src/lib/data/site-categories.ts";
import { createGambetaClient } from "../src/lib/gambeta/client.ts";
import {
  assignSlots, categoriesLine, importCategoriesFromSite, planCategories, previewCategories, publishCategories, stateFromCatalog,
  type CategoriesSource, type CategoriesState,
} from "../src/lib/gambeta/categories.ts";
import { saveCategoriesSchema } from "../src/lib/gambeta/categories-input.ts";
import { runPublish } from "../src/lib/gambeta/publish.ts";
import type { SiteCategory } from "../src/lib/gambeta/schemas.ts";

const prod = (id: string, name: string, sort: number, extra: Record<string, unknown> = {}) => ({
  id, name, sort_order: sort, active: true, review_status: "ok",
  variants: [{ id: `v-${id}`, label: "Entera" }], prices: [{ id: `pr-${id}`, variant_id: `v-${id}`, channel: "ambos", amount: 1000 }], ...extra,
});
const SITE = (): SiteCategory[] => [
  { id: "c1", slug: "pizzas", name: "Pizzas", subtitle: "Entera", channel_visibility: "ambos", sort_order: 0, active: true, products: [prod("p1", "Muzza", 0), prod("p2", "Fugazza", 1), prod("p3", "Calabresa", 2)] },
  { id: "c2", slug: "bebidas", name: "Bebidas", subtitle: null, channel_visibility: "salon", sort_order: 1, active: true, products: [prod("p4", "Agua", 10), prod("p5", "Gaseosa", 11)] },
  { id: "c3", slug: "oculta", name: "Oculta", subtitle: null, channel_visibility: "ambos", sort_order: 2, active: false, products: [] },
] as SiteCategory[];

describe("assignSlots", () => {
  it("sin cambios de orden no devuelve nada", () => {
    assert.equal(assignSlots(["a", "b"], new Map([["a", 5], ["b", 9]])).size, 0);
  });
  it("reparte los mismos valores del sitio entre los que se movieron", () => {
    const out = assignSlots(["b", "a", "c"], new Map([["a", 0], ["b", 1], ["c", 2]]));
    assert.deepEqual([...out], [["b", 0], ["a", 1]]);
  });
  it("con valores repetidos renumera desde el mínimo", () => {
    const out = assignSlots(["a", "b"], new Map([["a", 3], ["b", 3]]));
    assert.deepEqual([...out], [["b", 4]]);
  });
});

describe("planCategories", () => {
  const imported = (): CategoriesState => stateFromCatalog(SITE());

  it("estado importado sin tocar: no hay nada que publicar", () => {
    assert.deepEqual(planCategories(imported(), SITE()).ops, []);
  });
  it("tablas vacías: no hay plan", () => {
    assert.deepEqual(planCategories({ categories: [], products: [] }, SITE()).ops, []);
  });
  it("renombrar, subtítulo y ocultar mandan solo esos campos", () => {
    const app = imported();
    app.categories[0] = { ...app.categories[0], name: "Pizzas ricas", subtitle: "Nuevo" };
    app.categories[1] = { ...app.categories[1], visible: false };
    const ops = planCategories(app, SITE()).ops;
    assert.deepEqual(ops.map((o) => o.kind), ["category-update", "category-update"]);
    assert.deepEqual(ops[0].body, { name: "Pizzas ricas", subtitle: "Nuevo" });
    assert.deepEqual(ops[1].body, { active: false });
  });
  it("subtítulo vacío en la app equivale a null en el sitio", () => {
    assert.deepEqual(planCategories(imported(), SITE()).ops, []);
  });
  it("reordenar categorías: solo las que cambian de lugar", () => {
    const app = imported();
    const [a, b, c] = app.categories;
    app.categories = [{ ...b, sortOrder: 0 }, { ...a, sortOrder: 1 }, c];
    const ops = planCategories(app, SITE()).ops;
    assert.deepEqual(ops.map((o) => [o.kind === "category-update" ? o.siteId : "", o.body]), [["c2", { sort_order: 0 }], ["c1", { sort_order: 1 }]]);
  });
  it("reordenar productos manda solo sort_order (+ estado de revisión): nunca variantes ni precios", () => {
    const app = imported();
    app.products = app.products.map((p) => (p.siteProductId === "p3" ? { ...p, sortOrder: -1 } : p));
    const ops = planCategories(app, SITE()).ops;
    assert.ok(ops.length > 0);
    for (const op of ops) {
      assert.equal(op.kind, "product-order");
      assert.deepEqual(Object.keys(op.body).filter((k) => !["sort_order", "review_status", "review_note"].includes(k)), []);
      assert.ok(!("variants" in op.body) && !("prices" in op.body));
    }
    assert.deepEqual(ops.map((o) => o.kind === "product-order" ? [o.siteId, o.body.sort_order] : null), [["p3", 0], ["p1", 1], ["p2", 2]]);
  });
  it("conserva el estado pendiente del producto", () => {
    const site = SITE();
    site[0].products[1] = prod("p2", "Fugazza", 1, { review_status: "pendiente", review_note: "revisar" }) as never;
    const app = stateFromCatalog(site);
    app.products = app.products.map((p) => (p.siteProductId === "p2" ? { ...p, sortOrder: -5 } : p));
    const op = planCategories(app, site).ops.find((o) => o.kind === "product-order" && o.siteId === "p2");
    assert.deepEqual(op?.body, { sort_order: 0, review_status: "pendiente", review_note: "revisar" });
  });
  it("categoría nueva: alta con su lugar; sin nombre se ignora", () => {
    const app = imported();
    app.categories.push({ siteId: "new:12345678-aaaa", name: "Sándwiches", subtitle: "", visible: true, sortOrder: 99 });
    const ops = planCategories(app, SITE()).ops;
    assert.equal(ops.length, 1);
    assert.deepEqual(ops[0].body, { name: "Sándwiches", active: true, sort_order: 3 });
  });
  it("una categoría que ya no existe en el sitio avisa y no manda nada", () => {
    const app = imported();
    app.categories.push({ siteId: "zzz", name: "Fantasma", subtitle: "", visible: true, sortOrder: 50 });
    const plan = planCategories(app, SITE());
    assert.equal(plan.ops.length, 0);
    assert.equal(plan.warnings.length, 1);
  });
});

function memorySource(initial: CategoriesState) {
  const state: CategoriesState = { categories: [...initial.categories], products: [...initial.products] };
  const pushed: string[] = [];
  const source: CategoriesSource = {
    read: async () => ({ categories: [...state.categories], products: [...state.products] }),
    markPushed: async (ids) => { pushed.push(...ids); },
    rekey: async (appId, siteId) => { state.categories = state.categories.map((c) => (c.siteId === appId ? { ...c, siteId } : c)); },
  };
  return { state, pushed, source };
}

function fakeSite(catalog: SiteCategory[], opts: { failPath?: string } = {}) {
  const calls: Array<{ method: string; path: string; body?: Record<string, unknown> }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const path = String(url).replace("https://www.la-gambeta.com/api/v1", "");
    const method = init.method ?? "GET";
    calls.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const json = (data: unknown, status = 200) => new Response(JSON.stringify({ success: true, data }), { status });
    if (opts.failPath && path === opts.failPath) return new Response(JSON.stringify({ success: false, error: "no" }), { status: 500 });
    if (path.startsWith("/catalog")) return json(catalog);
    if (path.startsWith("/promotions")) return json([]);
    if (path === "/categories" && method === "POST") return json({ id: "c-new" }, 201);
    return json({});
  }) as unknown as typeof fetch;
  return { calls, client: createGambetaClient({ apiKey: "k", fetchImpl }) };
}
const writes = <T extends { method: string }>(calls: T[]): T[] => calls.filter((c) => c.method !== "GET");

describe("publishCategories", () => {
  it("con las tablas vacías no publica ni lee el sitio", async () => {
    const site = fakeSite(SITE());
    const { source } = memorySource({ categories: [], products: [] });
    const out = await publishCategories(site.client, source);
    assert.equal(out.status, "sin_cambios");
    assert.equal(site.calls.length, 0);
    assert.equal((await previewCategories(site.client, source)).status, "sin_cambios");
    assert.equal(site.calls.length, 0);
  });

  it("al día: lee el sitio pero no escribe", async () => {
    const site = fakeSite(SITE());
    const { source } = memorySource(stateFromCatalog(SITE()));
    assert.equal((await publishCategories(site.client, source)).status, "sin_cambios");
    assert.equal(writes(site.calls).length, 0);
  });

  it("renombra y reordena: PUT /categories y PUT /products solo con sort_order", async () => {
    const site = fakeSite(SITE());
    const base = stateFromCatalog(SITE());
    const { source, pushed } = memorySource({
      categories: base.categories.map((c) => (c.siteId === "c1" ? { ...c, name: "Pizzas ricas" } : c)),
      products: base.products.map((p) => (p.siteProductId === "p5" ? { ...p, sortOrder: 5 } : p)),
    });
    const out = await publishCategories(site.client, source);
    assert.equal(out.status, "publicado");
    assert.equal(categoriesLine(out), "Categorías y orden: 1 categoría, orden de 2 productos");
    const w = writes(site.calls);
    assert.deepEqual(w.map((c) => `${c.method} ${c.path}`), ["PUT /categories/c1", "PUT /products/p5", "PUT /products/p4"]);
    for (const c of w.filter((x) => x.path.startsWith("/products"))) {
      assert.ok(c.body && !("variants" in c.body) && !("prices" in c.body));
    }
    assert.deepEqual(pushed, ["c1"]);
  });

  it("alta de categoría: POST, y el id real reemplaza al provisorio", async () => {
    const site = fakeSite(SITE());
    const base = stateFromCatalog(SITE());
    const { source, state } = memorySource({ ...base, categories: [...base.categories, { siteId: "new:abcdef12-0000", name: "Nueva", subtitle: "x", visible: true, sortOrder: 9 }] });
    const out = await publishCategories(site.client, source);
    assert.equal(out.status, "publicado");
    assert.equal(writes(site.calls)[0].path, "/categories");
    assert.ok(state.categories.some((c) => c.siteId === "c-new"));
    assert.ok(!state.categories.some((c) => c.siteId.startsWith("new:")));
  });

  it("un error no lanza, no corta el resto y queda en el resultado", async () => {
    const site = fakeSite(SITE(), { failPath: "/categories/c1" });
    const base = stateFromCatalog(SITE());
    const { source } = memorySource({
      categories: base.categories.map((c) => (c.siteId === "c1" ? { ...c, name: "X" } : c.siteId === "c2" ? { ...c, visible: false } : c)),
      products: base.products,
    });
    const out = await publishCategories(site.client, source);
    assert.equal(out.status, "error");
    assert.match(categoriesLine(out)!, /^Categorías y orden: X: /);
    assert.ok(writes(site.calls).some((c) => c.path === "/categories/c2"));
  });
});

describe("«Traer del sitio» y almacenamiento", () => {
  it("importa categorías (también ocultas) y productos con su orden; reimportar reemplaza", async () => {
    const db = createTestDb();
    const store = createSiteCategoriesStore(db, systemActor("test"));
    const site = fakeSite(SITE());
    const out = await importCategoriesFromSite(site.client, store);
    assert.deepEqual(out, { categories: 3, products: 5 });
    const state = await store.read();
    assert.equal(state.categories.find((c) => c.siteId === "c3")?.visible, false);
    assert.deepEqual(state.products.filter((p) => p.siteCategoryId === "c2").map((p) => p.name), ["Agua", "Gaseosa"]);
    assert.equal(writes(site.calls).length, 0);
  });

  it("reimportar no pisa, borra ni reordena lo que la app ya tiene; solo agrega lo nuevo al final", async () => {
    const db = createTestDb();
    const store = createSiteCategoriesStore(db, systemActor("test"));
    await importCategoriesFromSite(fakeSite([SITE()[0], SITE()[1]]).client, store);
    await store.save({
      categories: [
        { siteId: "c2", name: "Mi Bebidas", subtitle: "", visible: false },
        { siteId: "c1", name: "Mis Pizzas", subtitle: "x", visible: true },
      ],
      productIds: (await store.read()).products.map((p) => p.siteProductId).reverse(),
    });
    const before = await store.read();
    const none = await importCategoriesFromSite(fakeSite([SITE()[0], SITE()[1]]).client, store);
    assert.deepEqual(none, { categories: 0, products: 0 });
    assert.deepEqual(await store.read(), before);

    // El sitio ya no tiene c1 pero suma c3: c1 se queda y c3 va al final.
    const out = await importCategoriesFromSite(fakeSite([SITE()[1], SITE()[2]]).client, store);
    assert.equal(out.categories, 1);
    const after = await store.read();
    assert.deepEqual(after.categories.map((c) => c.siteId), ["c2", "c1", "c3"]);
    assert.equal(after.categories[0].name, "Mi Bebidas");
    assert.equal(after.categories[0].visible, false);
    const kept = before.products.map((p) => p.siteProductId);
    assert.deepEqual(after.products.map((p) => p.siteProductId).slice(0, kept.length), kept);
  });

  it("save: guarda el orden de la pantalla, acepta altas new:, rechaza ids desconocidos", async () => {
    const db = createTestDb();
    const store = createSiteCategoriesStore(db, systemActor("test"));
    await store.addMissing(stateFromCatalog(SITE()));
    await store.save({
      categories: [
        { siteId: "c2", name: "Bebidas", subtitle: "", visible: true },
        { siteId: "c1", name: "Pizzas", subtitle: "Entera", visible: true },
        { siteId: "c3", name: "Oculta", subtitle: "", visible: false },
        { siteId: "new:12345678-aaaa", name: "Nueva", subtitle: "", visible: true },
      ],
      productIds: ["p3", "p1", "p2"],
    });
    const state = await store.read();
    assert.deepEqual(state.categories.map((c) => c.siteId), ["c2", "c1", "c3", "new:12345678-aaaa"]);
    assert.deepEqual(state.products.filter((p) => p.siteCategoryId === "c1").map((p) => p.siteProductId), ["p3", "p1", "p2"]);
    await assert.rejects(store.save({ categories: [], productIds: ["nope"] }));
    await assert.rejects(store.save({ categories: [{ siteId: "nope", name: "x", subtitle: "", visible: true }], productIds: [] }));
  });

  it("la API de guardado valida el cuerpo", () => {
    const ok = { categories: [{ siteId: "c1", name: " Pizzas ", subtitle: "", visible: true }], productIds: ["p1"] };
    assert.equal(saveCategoriesSchema.safeParse(ok).success, true);
    assert.equal(saveCategoriesSchema.parse(ok).categories[0].name, "Pizzas");
    const bad = (v: unknown) => assert.equal(saveCategoriesSchema.safeParse(v).success, false);
    bad({ ...ok, categories: [{ ...ok.categories[0], name: "  " }] });
    bad({ ...ok, categories: [ok.categories[0], ok.categories[0]] });
    bad({ ...ok, productIds: ["p1", "p1"] });
    bad({ ...ok, categories: [{ ...ok.categories[0], siteId: "new:x" }] });
    bad({ ...ok, extra: 1 });
    bad({ ...ok, categories: [{ ...ok.categories[0], visible: "si" }] });
    bad({ ...ok, categories: [{ ...ok.categories[0], name: "x".repeat(121) }] });
  });
});

describe("runPublish integra categorías y orden", () => {
  it("corrida completa publica y deja el resultado en el resumen; sin datos no escribe", async () => {
    const db = createTestDb();
    const actor = systemActor("test");
    const store = createPublishStore(db, actor);
    const cats = createSiteCategoriesStore(db, actor);
    const source: CategoriesSource = { read: () => cats.read(), markPushed: (i, a) => cats.markPushed(i, a), rekey: (a, s) => cats.rekey(a, s) };

    const empty = fakeSite(SITE());
    const first = await runPublish({ store, client: empty.client, publicBaseUrl: null, categories: source }, { trigger: "manual" });
    assert.equal(first.status, "ok");
    assert.equal(writes(empty.calls).length, 0);

    await cats.addMissing(stateFromCatalog(SITE()));
    await cats.save({ categories: [{ siteId: "c1", name: "Pizzas!", subtitle: "Entera", visible: true }, { siteId: "c2", name: "Bebidas", subtitle: "", visible: true }, { siteId: "c3", name: "Oculta", subtitle: "", visible: false }], productIds: ["p1", "p2", "p3", "p4", "p5"] });
    const site = fakeSite(SITE());
    const out = await runPublish({ store, client: site.client, publicBaseUrl: null, categories: source }, { trigger: "manual" });
    assert.equal(out.status, "ok");
    assert.ok(out.status === "ok" && out.summary.categories?.status === "publicado");
    assert.deepEqual(writes(site.calls).map((c) => `${c.method} ${c.path}`), ["PUT /categories/c1"]);
  });
});
