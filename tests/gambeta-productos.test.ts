import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTestDb } from "./helpers/sqlite-d1.ts";
import { systemActor } from "../src/lib/data/actor.ts";

const { catalogSchema } = await import("../src/lib/gambeta/schemas.ts");
const { planPublish } = await import("../src/lib/gambeta/publish-plan.ts");
const { runPublish } = await import("../src/lib/gambeta/publish.ts");
const { createGambetaClient } = await import("../src/lib/gambeta/client.ts");
const { createPublishStore } = await import("../src/lib/data/site-publish.ts");
const { createProductsRepo } = await import("../src/lib/data/site-products.ts");
const { importedFromCatalog, importProductsFromSite } = await import("../src/lib/gambeta/products.ts");
const { removedItems } = await import("../src/lib/gambeta/products-model.ts");
const { saveProductSchema } = await import("../src/lib/gambeta/products-input.ts");
const { planCategories } = await import("../src/lib/gambeta/categories.ts");

const KEY = "lg_supersecreta_123456";
const price = (id: string, variant_id: string | null, channel: string, amount: number | null) => ({ id, variant_id, channel, amount, active: true });

function siteCatalog() {
  return catalogSchema.parse([
    {
      id: "c-pizzas", name: "Pizzas", channel_visibility: "ambos", active: true,
      products: [
        {
          id: "muzza", name: "Muzzarella", description: "Clásica", active: true, review_status: "pendiente", review_note: "revisar foto", sort_order: 3,
          variants: [{ id: "muzza-e", label: "Entera", sort_order: 0 }, { id: "muzza-p", label: "Porción", sort_order: 1 }],
          prices: [price("p1", "muzza-e", "salon", 25000), price("p2", "muzza-e", "delivery", 27000), price("p3", "muzza-p", "salon", 4000), price("p4", "muzza-p", "delivery", null)],
        },
      ],
    },
  ]);
}
const site = siteCatalog();
const local = () => importedFromCatalog(site)[0];
const app = (id: string, priceCents: number) => ({ id, name: id, priceCents, imageUrl: "", isActive: true });
const link = (appProductId: string, siteId: string, siteVariantId: string | null) => ({ appProductId, siteId, siteVariantId, kind: "product" as const, pushedImageUrl: null });
const plan = (edits: unknown[], extra: Record<string, unknown> = {}) =>
  planPublish({ appProducts: [], links: [], catalog: site, promotions: [], edits: edits as never, ...extra });

describe("productos del sitio: plan", () => {
  it("la copia importada coincide con el sitio: no hay nada que publicar", () => {
    assert.equal(plan([local()]).ops.length, 0);
    assert.equal(plan([]).ops.length, 0);
  });

  it("renombrar el producto y la variante manda solo lo que cambió, con la lista completa", () => {
    const e = local();
    e.name = "Muzza";
    e.variants[1].label = "Porciones";
    const { ops } = plan([e]);
    assert.equal(ops.length, 1);
    const body = ops[0].body as Record<string, unknown>;
    assert.equal(body.name, "Muzza");
    assert.equal("description" in body, false);
    assert.deepEqual(body.variants, [{ id: "muzza-e", label: "Entera" }, { id: "muzza-p", label: "Porciones" }]);
    assert.equal((body.prices as unknown[]).length, 4); // lista completa, nada se pierde
    assert.ok(ops[0].changes.some((c) => /«Porción» → «Porciones»/.test(c)));
  });

  it("alta de variante: id new:x, sin precio (Consultar) y los precios existentes intactos", () => {
    const e = local();
    e.variants.push({ id: "new:a", label: "Media" });
    const { ops } = plan([e]);
    const body = ops[0].body as { variants: Array<{ id: string }>; prices: Array<{ id: string; amount: number | null }> };
    assert.deepEqual(body.variants.map((v) => v.id), ["muzza-e", "muzza-p", "new:a"]);
    assert.deepEqual(body.prices.map((p) => p.id), ["p1", "p2", "p3", "p4"]);
    assert.deepEqual(ops[0].edit?.newVariantIds, ["new:a"]);
  });

  it("amount null se conserva y review_status/review_note se devuelven tal cual", () => {
    const e = local();
    e.description = "Nueva";
    const { ops } = plan([e]);
    const body = ops[0].body as Record<string, unknown>;
    assert.equal(body.review_status, "pendiente");
    assert.equal(body.review_note, "revisar foto");
    e.variants.push({ id: "new:a", label: "Media" });
    const prices = plan([e]).ops[0].body.prices as Array<{ id: string; amount: number | null }>;
    assert.equal(prices.find((p) => p.id === "p4")?.amount, null);
  });

  it("los precios del editor se ignoran: salen de Fudo / del sitio", () => {
    const e = local();
    e.prices = e.prices.map((p) => ({ ...p, amount: 1 }));
    assert.equal(plan([e]).ops.length, 0);
  });

  it("la baja de una variante sin confirmar no elimina nada y queda pendiente", () => {
    const e = local();
    e.variants = e.variants.filter((v) => v.id !== "muzza-p");
    e.name = "Muzza";
    const p = plan([e]);
    const body = p.ops[0].body as { variants?: Array<{ id: string }>; prices?: unknown[] };
    assert.equal(body.variants, undefined); // sin cambios de variantes: ni se mandan
    assert.equal(p.pendingRemovals.length, 1);
    assert.match(p.pendingRemovals[0].items[0], /variante «Porción» y sus 2 precios/);
    assert.ok(p.warnings.some((w) => /falta confirmar la baja/.test(w)));
    // y solo con la baja (sin otro cambio) tampoco hay operación
    e.name = "Muzzarella";
    const only = plan([e]);
    assert.equal(only.ops.length, 0);
    assert.equal(only.pendingRemovals.length, 1);
  });

  it("la baja confirmada elimina la variante y sus precios (lista completa sin ellos)", () => {
    const e = local();
    e.variants = e.variants.filter((v) => v.id !== "muzza-p");
    const { ops } = plan([e], { confirmDeletes: ["muzza"] });
    const body = ops[0].body as { variants: Array<{ id: string }>; prices: Array<{ id: string }> };
    assert.deepEqual(body.variants.map((v) => v.id), ["muzza-e"]);
    assert.deepEqual(body.prices.map((p) => p.id), ["p1", "p2"]);
    assert.equal(ops[0].edit?.removalsApplied, true);
  });

  it("una variante vinculada a Fudo no se puede eliminar ni siquiera confirmando", () => {
    const e = local();
    e.variants = e.variants.filter((v) => v.id !== "muzza-p");
    const p = planPublish({
      appProducts: [app("porcion", 450000)], links: [link("porcion", "muzza", "muzza-p")], catalog: site, promotions: [], edits: [e], confirmDeletes: ["muzza"],
    });
    const body = p.ops[0].body as { variants?: unknown[]; prices: Array<{ id: string; amount: number | null }> };
    assert.equal(body.variants, undefined);
    assert.ok(p.warnings.some((w) => /vinculada a un producto de la app/.test(w)));
    assert.equal(body.prices.find((x) => x.id === "p3")?.amount, 4500);
  });

  it("el precio vinculado gana y no se duplica el PUT: una sola operación con ambas fuentes", () => {
    const e = local();
    e.name = "Muzza";
    const p = planPublish({
      appProducts: [app("entera", 2_600_000), app("porcion", 450000)],
      links: [link("entera", "muzza", "muzza-e"), link("porcion", "muzza", "muzza-p")], catalog: site, promotions: [], edits: [e],
    });
    assert.equal(p.ops.length, 1);
    const body = p.ops[0].body as { name: string; prices: Array<{ id: string; amount: number | null }> };
    assert.equal(body.name, "Muzza");
    const amounts = Object.fromEntries(body.prices.map((x) => [x.id, x.amount]));
    assert.deepEqual(amounts, { p1: 26000, p2: 26000, p3: 4500, p4: null });
    assert.deepEqual(p.ops[0].appProductIds.sort(), ["entera", "porcion"]);
  });

  it("sin copia local el comportamiento de los vínculos no cambia (y no manda review_status)", () => {
    const p = planPublish({ appProducts: [app("entera", 2_600_000)], links: [link("entera", "muzza", "muzza-e")], catalog: site, promotions: [] });
    assert.equal(p.ops.length, 1);
    assert.equal("review_status" in p.ops[0].body, false);
    assert.equal(p.ops[0].edit, undefined);
  });

  it("onlySiteIds y onlyAppProductIds recortan las operaciones", () => {
    const e = local();
    e.name = "Muzza";
    assert.equal(plan([e], { onlySiteIds: ["otro"] }).ops.length, 0);
    assert.equal(plan([e], { onlyAppProductIds: ["x"] }).ops.length, 0); // edición pura: no la dispara un cambio de producto de la app
    assert.equal(plan([e], { onlySiteIds: ["muzza"] }).ops.length, 1);
  });

  it("removedItems (diálogo de la pantalla) lista variantes con sus precios", () => {
    const before = local();
    const after = { ...before, variants: before.variants.filter((v) => v.id !== "muzza-p") };
    assert.deepEqual(removedItems(before, after), ["Variante «Porción» y sus 2 precios"]);
    assert.deepEqual(removedItems(before, after, new Set(["muzza-p"])), []);
  });

  it("el sort_order de categories.ts no se pisa: sigue siendo un PUT parcial sin variantes ni precios", () => {
    const two = catalogSchema.parse([
      { id: "c", name: "C", products: [
        { id: "m", name: "M", sort_order: 3, review_status: "pendiente", variants: [{ id: "v", label: "E" }], prices: [price("p", "v", "salon", 1)] },
        { id: "f", name: "F", sort_order: 4, variants: [], prices: [] },
      ] },
    ]);
    const cats = planCategories(
      { categories: [], products: [
        { siteProductId: "f", siteCategoryId: "c", name: "F", sortOrder: 0 },
        { siteProductId: "m", siteCategoryId: "c", name: "M", sortOrder: 1 },
      ] },
      two,
    );
    const ops = cats.ops.filter((o) => o.kind === "product-order");
    assert.equal(ops.length, 2);
    for (const op of ops) assert.equal("variants" in op.body || "prices" in op.body, false);
    assert.equal(ops.find((o) => o.siteId === "m")?.body.review_status, "pendiente");
  });
});

describe("productos del sitio: validación", () => {
  const ok = { siteId: "muzza", name: "Muzza", description: "", variants: [{ id: "muzza-e", label: "Entera" }] };
  it("acepta lo válido y rechaza nombres vacíos, repetidos y campos de más (precios)", () => {
    assert.equal(saveProductSchema.safeParse(ok).success, true);
    assert.equal(saveProductSchema.safeParse({ ...ok, name: " " }).success, false);
    assert.equal(saveProductSchema.safeParse({ ...ok, variants: [{ id: "a", label: "X" }, { id: "b", label: "x" }] }).success, false);
    assert.equal(saveProductSchema.safeParse({ ...ok, prices: [] }).success, false);
  });
});

function setup(initial = site) {
  const db = createTestDb();
  const actor = systemActor("test");
  const repo = createProductsRepo(db, actor);
  const calls: Array<{ method: string; path: string; body?: Record<string, unknown> }> = [];
  let catalog = structuredClone(initial) as unknown as typeof site;
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname.replace("/api/v1", "");
    const method = init.method ?? "GET";
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    calls.push({ method, path, body });
    if (method === "PUT" && path.startsWith("/products/")) {
      // El sitio real: reemplaza variantes y precios y asigna ids a lo nuevo.
      const p = catalog.flatMap((c) => c.products).find((x) => x.id === path.split("/")[2])!;
      if (body?.name) p.name = String(body.name);
      if (Array.isArray(body?.variants)) {
        p.variants = (body.variants as Array<{ id: string; label: string }>).map((v) => ({ id: v.id.startsWith("new:") ? `v-${v.label}` : v.id, label: v.label }));
      }
      if (Array.isArray(body?.prices)) p.prices = body.prices as never;
    }
    const data = path.startsWith("/catalog") ? catalog : path.startsWith("/promotions") ? [] : { id: "x" };
    return new Response(JSON.stringify({ success: true, data }), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  const client = createGambetaClient({ apiKey: KEY, fetchImpl });
  const store = createPublishStore(db, actor);
  const deps = { store, client, publicBaseUrl: null, products: repo.source };
  return { db, repo, calls, deps, client };
}
const puts = <T extends { method: string }>(calls: T[]): T[] => calls.filter((c) => c.method === "PUT");

describe("productos del sitio: ejecución", () => {
  it("tabla vacía: no se publica nada", async () => {
    const t = setup();
    const out = await runPublish(t.deps, { trigger: "cron" });
    assert.ok(out.status === "ok" || out.status === "sin_vinculos");
    assert.equal(puts(t.calls).length, 0);
  });

  it("importar, editar, publicar: un solo PUT y los ids new:x quedan resueltos (sin duplicar en la corrida siguiente)", async () => {
    const t = setup();
    const r = await importProductsFromSite(t.client, t.repo);
    assert.equal(r.imported, 1);
    const stored = (await t.repo.list())[0];
    await t.repo.save({ siteId: "muzza", name: "Muzza", description: stored.description, variants: [...stored.variants, { id: "new:a", label: "Media" }] });
    assert.equal((await t.repo.list())[0].dirty, true);

    const out = await runPublish(t.deps, { trigger: "cron" });
    assert.equal(out.status, "ok");
    assert.equal(puts(t.calls).length, 1);
    const row = (await t.repo.list())[0];
    assert.deepEqual(row.variants.map((v) => v.id), ["muzza-e", "muzza-p", "v-Media"]);
    assert.equal(row.dirty, false);
    await runPublish(t.deps, { trigger: "cron" });
    assert.equal(puts(t.calls).length, 1); // segunda corrida: nada que hacer
  });

  it("el cron nunca elimina: deja aviso; confirmar desde la pantalla sí elimina", async () => {
    const t = setup();
    await importProductsFromSite(t.client, t.repo);
    const stored = (await t.repo.list())[0];
    await t.repo.save({ siteId: "muzza", name: stored.name, description: stored.description, variants: stored.variants.filter((v) => v.id !== "muzza-p") });

    const cron = await runPublish(t.deps, { trigger: "cron" });
    assert.equal(puts(t.calls).length, 0);
    assert.ok(cron.status !== "sin_clave" && cron.status !== "ocupado" && cron.status !== "sin_vinculos");
    if ("summary" in cron) assert.equal(cron.summary.products?.pendingRemovals.length, 1);
    assert.equal((await t.repo.list())[0].dirty, true); // sigue sin publicar: no se marca al día

    const confirmed = await runPublish(t.deps, { trigger: "manual", onlySiteIds: ["muzza"], confirmDeletes: ["muzza"] });
    assert.equal(confirmed.status, "ok");
    const put = puts(t.calls)[0].body as { variants: Array<{ id: string }>; prices: Array<{ id: string }> };
    assert.deepEqual(put.variants.map((v) => v.id), ["muzza-e"]);
    assert.deepEqual(put.prices.map((p) => p.id), ["p1", "p2"]);
    assert.equal((await t.repo.list())[0].dirty, false);
  });

  it("traer del sitio nunca pisa productos que ya están en la app (editados o no)", async () => {
    const t = setup();
    await importProductsFromSite(t.client, t.repo);
    await t.repo.save({ siteId: "muzza", name: "Mi cambio", description: "", variants: [] });
    const before = (await t.repo.list())[0];
    const again = await importProductsFromSite(t.client, t.repo);
    assert.deepEqual(again, { imported: 0, skipped: 1 });
    assert.deepEqual((await t.repo.list())[0], before);
  });

  it("traer del sitio agrega solo los productos nuevos y no borra los que el sitio ya no tiene", async () => {
    const t = setup();
    await importProductsFromSite(t.client, t.repo);
    const [muzza] = await t.repo.list();
    const extra = { ...muzza, siteId: "solo-en-app", name: "Solo en la app", variants: [], prices: [] };
    const r = await t.repo.importAll([{ ...extra, sortOrder: 9 }, { ...muzza, name: "Otro nombre", sortOrder: 0 }]);
    assert.deepEqual(r, { imported: 1, skipped: 1 });
    const names = Object.fromEntries((await t.repo.list()).map((p) => [p.siteId, p.name]));
    assert.equal(names.muzza, "Muzzarella");
    assert.equal(names["solo-en-app"], "Solo en la app");
    await importProductsFromSite(t.client, t.repo);
    assert.equal((await t.repo.list()).length, 2);
  });
});
