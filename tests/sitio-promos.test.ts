import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTestDb } from "./helpers/sqlite-d1.ts";
import { systemActor } from "../src/lib/data/actor.ts";

const { promotionsSchema } = await import("../src/lib/gambeta/schemas.ts");
const { createGambetaClient } = await import("../src/lib/gambeta/client.ts");
const { createPromosRepo } = await import("../src/lib/data/site-promos.ts");
const { createPublishStore } = await import("../src/lib/data/site-publish.ts");
const { runPublish } = await import("../src/lib/gambeta/publish.ts");
const P = await import("../src/lib/gambeta/promos.ts");

const KEY = "lg_clave_promos_123456";
const BASE = "https://pub-app.r2.dev";
const SITE_PHOTO = "https://pub-8442be6f8cd2447fa1e48235f4be6411.r2.dev/promos/a.jpg";
const NOW = new Date("2026-11-29T12:00:00Z");

const sitePromo = (over: Record<string, unknown> = {}) => ({
  id: "bombazo", name: "Bombazo", description: "Dos pizzas", price: 20000, channel: "delivery", active: true, start_at: null, end_at: null,
  terms: "Solo delivery", image_url: SITE_PHOTO, sort_order: 1,
  items: [{ id: "i1", promotion_id: "bombazo", product_id: "muzza", quantity: 2, variant_id: null, choice_group: null, notes: null }],
  ...over,
});

interface Call { method: string; path: string; body?: Record<string, unknown> }

function fakeSite(promos: Array<Record<string, unknown>>, opts: { failPut?: boolean } = {}) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const path = String(url).replace("https://www.la-gambeta.com/api/v1", "");
    const method = init.method ?? "GET";
    const isForm = init.body instanceof FormData;
    calls.push({ method, path, body: isForm || init.body === undefined ? undefined : JSON.parse(String(init.body)) });
    const json = (data: unknown) => new Response(JSON.stringify({ success: true, data }), { status: 200 });
    if (path.startsWith("/catalog")) return json([]);
    if (path.startsWith("/promotions") && method === "GET") return json(JSON.parse(JSON.stringify(promos)));
    if (path === "/promotions" && method === "POST") return json({ id: "promo-nueva" });
    if (path === "/media") return json({ url: "https://www.la-gambeta.com/media/subida.jpg", key: "k" });
    if (method === "PUT" && opts.failPut) return new Response(JSON.stringify({ success: false, error: `fallo con ${KEY}` }), { status: 500 });
    return json({});
  }) as unknown as typeof fetch;
  return { calls, client: createGambetaClient({ apiKey: KEY, fetchImpl }) };
}

const photoFetch = (async () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "image/jpeg" } })) as unknown as typeof fetch;

function setup(promos: Array<Record<string, unknown>> = [sitePromo()], opts: Parameters<typeof fakeSite>[1] = {}) {
  const db = createTestDb();
  const repo = createPromosRepo(db, systemActor("test"));
  const site = fakeSite(promos, opts);
  const ctx = { fetchImpl: photoFetch, publicBaseUrl: BASE, now: () => NOW };
  const imp = () => P.importPromosFromSite(site.client, repo.source, { newId: () => crypto.randomUUID() });
  const writes = () => site.calls.filter((c) => c.method !== "GET");
  return { db, repo, site, ctx, imp, writes };
}

const noLinks: ReadonlySet<string> = new Set();

describe("promos: importar del sitio", () => {
  it("copia las promos con ítems, fechas y términos, sin traer la foto", async () => {
    const t = setup([sitePromo({ end_at: "2026-12-31T02:59:59.999Z" }), sitePromo({ id: "otra", name: "Otra", active: false, image_url: null })]);
    const r = await t.imp();
    assert.equal(r.imported, 2);
    const rows = await t.repo.source.list();
    const b = rows.find((x) => x.siteId === "bombazo")!;
    assert.equal(b.name, "Bombazo");
    assert.equal(b.terms, "Solo delivery");
    assert.equal(b.endAt, "2026-12-31T02:59:59.999Z");
    assert.deepEqual(b.items, [{ product_id: "muzza", quantity: 2, variant_id: null, choice_group: null, notes: null }]);
    assert.equal(b.imageUrl, "");
    assert.equal(b.imageSiteUrl, "");
    assert.equal(rows.find((x) => x.siteId === "otra")!.active, false);
  });

  it("no pisa promos ya importadas y se puede repetir", async () => {
    const t = setup();
    await t.imp();
    const [row] = await t.repo.source.list();
    await t.repo.save(row.id, { ...row, name: "Editada" });
    const again = await t.imp();
    assert.equal(again.imported, 0);
    assert.equal((await t.repo.source.list())[0].name, "Editada");
  });

  it("nunca descarga fotos del sitio y la promo queda sin foto de la app", async () => {
    const t = setup();
    const realFetch = globalThis.fetch;
    const fetched: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      fetched.push(String(input));
      return new Response(new Uint8Array([1]), { status: 200, headers: { "content-type": "image/jpeg" } });
    }) as typeof fetch;
    try {
      const r = await t.imp();
      assert.equal(r.imported, 1);
      assert.deepEqual(r.warnings, []);
    } finally {
      globalThis.fetch = realFetch;
    }
    assert.equal(fetched.length, 0);
    const [row] = await t.repo.source.list();
    assert.equal(row.imageUrl, "");
    assert.equal(row.imageSiteUrl, "");
    assert.ok(!t.site.calls.some((c) => c.path.includes("r2.dev")));
  });
});

describe("promos: no publicar con la tabla vacía", () => {
  it("no lee ni escribe en el sitio", async () => {
    const t = setup();
    const r = await P.publishPromos(t.site.client, t.repo.source, t.ctx, noLinks);
    assert.equal(r.status, "sin_cambios");
    assert.equal(t.site.calls.length, 0);
  });
});

describe("promos: diff", () => {
  it("sin cambios después de importar → no manda nada", async () => {
    const t = setup();
    await t.imp();
    const r = await P.publishPromos(t.site.client, t.repo.source, t.ctx, noLinks);
    assert.equal(r.status, "sin_cambios");
    assert.equal(t.writes().length, 0);
  });

  it("editar el texto manda solo ese campo (el PUT no toca ítems ni fechas)", async () => {
    const t = setup();
    await t.imp();
    const [row] = await t.repo.source.list();
    await t.repo.save(row.id, { ...row, description: "Dos pizzas y gaseosa" });
    const r = await P.publishPromos(t.site.client, t.repo.source, t.ctx, noLinks);
    assert.equal(r.status, "publicado");
    assert.deepEqual(t.writes().map((c) => [c.method, c.path, c.body]), [["PUT", "/promotions/bombazo", { description: "Dos pizzas y gaseosa" }]]);
    assert.equal((await t.repo.source.list())[0].lastError, null);
  });

  it("cambiar ítems manda la lista completa; sin cambiarlos no viaja", async () => {
    const t = setup();
    await t.imp();
    const [row] = await t.repo.source.list();
    await t.repo.save(row.id, { ...row, items: [...row.items, { product_id: "fuga", quantity: 1, variant_id: "fe", choice_group: null, notes: "a elección" }] });
    await P.publishPromos(t.site.client, t.repo.source, t.ctx, noLinks);
    const body = t.writes()[0].body!;
    assert.deepEqual(Object.keys(body), ["items"]);
    assert.deepEqual(body.items, [{ quantity: 2, product_id: "muzza" }, { quantity: 1, product_id: "fuga", variant_id: "fe", notes: "a elección" }]);
  });

  it("fechas de vigencia: solo manda start_at/end_at cuando cambian; vaciar manda null", async () => {
    const t = setup([sitePromo({ start_at: "2026-12-01T03:00:00.000Z" })]);
    await t.imp();
    const [row] = await t.repo.source.list();
    await t.repo.save(row.id, { ...row, endAt: P.dayKeyToEndIso("2026-12-31") });
    await P.publishPromos(t.site.client, t.repo.source, t.ctx, noLinks);
    assert.deepEqual(t.writes()[0].body, { end_at: "2027-01-01T02:59:59.999Z" });
    await t.repo.save(row.id, { ...row, startAt: null, endAt: P.dayKeyToEndIso("2026-12-31") });
    await P.publishPromos(t.site.client, t.repo.source, t.ctx, noLinks);
    // (el sitio de prueba no guarda los cambios: sigue con su fin viejo, por eso el fin viaja de nuevo)
    assert.deepEqual(t.writes()[1].body, { start_at: null, end_at: "2027-01-01T02:59:59.999Z" });
  });

  it("desactivar una promo no vinculada manda active=false", async () => {
    const t = setup();
    await t.imp();
    const [row] = await t.repo.source.list();
    await t.repo.save(row.id, { ...row, active: false });
    await P.publishPromos(t.site.client, t.repo.source, t.ctx, noLinks);
    assert.deepEqual(t.writes()[0].body, { active: false });
  });

  it("un error del sitio queda anotado sin la clave y no corta las demás", async () => {
    const t = setup([sitePromo(), sitePromo({ id: "dos", name: "Dos" })], { failPut: true });
    await t.imp();
    for (const row of await t.repo.source.list()) await t.repo.save(row.id, { ...row, terms: "Nuevo" });
    const r = await P.publishPromos(t.site.client, t.repo.source, t.ctx, noLinks);
    assert.equal(r.status, "error");
    assert.equal(t.writes().length, 2);
    const rows = await t.repo.source.list();
    assert.ok(rows.every((x) => x.lastError && !x.lastError.includes(KEY)));
  });
});

describe("promos: precio, estado y foto según vínculo (una sola fuente)", () => {
  it("vinculada: no manda precio, active ni foto aunque la app tenga otros valores", async () => {
    const t = setup();
    await t.imp();
    const [row] = await t.repo.source.list();
    await t.repo.save(row.id, { ...row, price: 99999, active: false, imageUrl: `${BASE}/otra.jpg`, name: "Bombazo XL" });
    await P.publishPromos(t.site.client, t.repo.source, t.ctx, new Set(["bombazo"]));
    assert.deepEqual(t.writes().map((c) => c.body), [{ name: "Bombazo XL" }]);
    assert.equal(t.site.calls.some((c) => c.path === "/media"), false);
  });

  it("no vinculada: manda precio y no manda null cuando el precio de la app está vacío", async () => {
    const t = setup();
    await t.imp();
    const [row] = await t.repo.source.list();
    await t.repo.save(row.id, { ...row, price: 22000 });
    await P.publishPromos(t.site.client, t.repo.source, t.ctx, noLinks);
    assert.deepEqual(t.writes()[0].body, { price: 22000 });
    await t.repo.save(row.id, { ...row, price: null });
    await P.publishPromos(t.site.client, t.repo.source, t.ctx, noLinks);
    assert.equal(t.writes().length, 1);
  });
});

describe("promos: foto", () => {
  it("sube la foto nueva una sola vez y recuerda el par app↔sitio", async () => {
    const t = setup();
    await t.imp();
    const [row] = await t.repo.source.list();
    await t.repo.save(row.id, { ...row, imageUrl: `${BASE}/nueva.jpg` });
    await P.publishPromos(t.site.client, t.repo.source, t.ctx, noLinks);
    assert.equal(t.site.calls.filter((c) => c.path === "/media").length, 1);
    assert.equal(t.writes().find((c) => c.method === "PUT")!.body!.image_url, "https://www.la-gambeta.com/media/subida.jpg");
    assert.equal((await t.repo.source.list())[0].imageSiteUrl, "https://www.la-gambeta.com/media/subida.jpg");
  });

  it("una foto fuera de nuestro almacenamiento no se sube (advertencia)", async () => {
    const t = setup();
    await t.imp();
    const [row] = await t.repo.source.list();
    await t.repo.save(row.id, { ...row, imageUrl: "https://otro.example.com/x.jpg" });
    const plan = P.planPromos({ rows: await t.repo.source.list(), sitePromos: promotionsSchema.parse([sitePromo()]), linkedSiteIds: noLinks, publicBaseUrl: BASE });
    assert.equal(plan.ops.length, 0);
    assert.match(plan.warnings[0], /almacenamiento de la app/);
  });
});

describe("promos: alta de promo nueva", () => {
  it("POST con todo, guarda el id del sitio y no la duplica en la corrida siguiente", async () => {
    const t = setup([]);
    const saved = await t.repo.save(null, { name: "Nueva", description: "d", items: [], startAt: null, endAt: null, terms: "t", imageUrl: `${BASE}/n.jpg`, price: 15000, active: true });
    await P.publishPromos(t.site.client, t.repo.source, t.ctx, noLinks);
    const post = t.writes().find((c) => c.method === "POST" && c.path === "/promotions")!;
    assert.equal(post.path, "/promotions");
    assert.deepEqual(post.body, { name: "Nueva", active: true, channel: "delivery", description: "d", terms: "t", price: 15000, image_url: "https://www.la-gambeta.com/media/subida.jpg" });
    assert.equal((await t.repo.get(saved!.id))!.siteId, "promo-nueva");
    t.site.calls.length = 0;
    const again = await P.publishPromos(t.site.client, t.repo.source, t.ctx, noLinks);
    assert.equal(t.writes().length, 0);
    assert.notEqual(again.status, "error");
  });

  it("dos corridas a la vez: el reclamo evita el alta doble", async () => {
    const t = setup([]);
    const saved = await t.repo.save(null, { name: "Nueva", description: "", items: [], startAt: null, endAt: null, terms: "", imageUrl: "", price: null, active: true });
    assert.equal(await t.repo.source.claimCreate(saved!.id, NOW.toISOString(), new Date(NOW.getTime() - 300_000).toISOString()), true);
    const r = await P.publishPromos(t.site.client, t.repo.source, t.ctx, noLinks);
    assert.equal(t.writes().length, 0);
    assert.equal(r.status, "publicado");
  });

  it("solo se borran las promos que nunca se publicaron", async () => {
    const t = setup();
    await t.imp();
    const local = await t.repo.save(null, { name: "Borrador", description: "", items: [], startAt: null, endAt: null, terms: "", imageUrl: "", price: null, active: true });
    assert.equal(await t.repo.removeUnpublished(local!.id), true);
    const [imported] = await t.repo.source.list();
    assert.equal(await t.repo.removeUnpublished(imported.id), false);
  });
});

describe("promos: validación y fechas", () => {
  const base = { name: "X", active: true };
  it("acepta lo mínimo y normaliza", () => {
    const r = P.parsePromoEdit({ ...base, name: "  Promo  ", items: [{ product_id: "a", quantity: 2 }], startAt: "2026-12-01T03:00:00Z" });
    assert.ok(r.ok);
    if (r.ok) {
      assert.equal(r.value.name, "Promo");
      assert.deepEqual(r.value.items, [{ product_id: "a", quantity: 2, variant_id: null, choice_group: null, notes: null }]);
      assert.equal(r.value.startAt, "2026-12-01T03:00:00.000Z");
    }
  });
  it("rechaza nombre vacío, fin antes del inicio, ítems inválidos y campos desconocidos", () => {
    assert.equal(P.parsePromoEdit({ ...base, name: " " }).ok, false);
    assert.equal(P.parsePromoEdit({ ...base, startAt: "2026-12-10T00:00:00Z", endAt: "2026-12-01T00:00:00Z" }).ok, false);
    assert.equal(P.parsePromoEdit({ ...base, items: [{ product_id: null, quantity: 1 }] }).ok, false);
    assert.equal(P.parsePromoEdit({ ...base, items: [{ product_id: "a", quantity: 0 }] }).ok, false);
    assert.equal(P.parsePromoEdit({ ...base, startAt: "no-fecha" }).ok, false);
    assert.equal(P.parsePromoEdit({ ...base, siteId: "x" }).ok, false);
    assert.equal(P.parsePromoEdit({ ...base, price: -1 }).ok, false);
  });
  it("días en hora argentina y estado vigente/vencida/programada/inactiva", () => {
    assert.equal(P.dayKeyToStartIso("2026-12-01"), "2026-12-01T03:00:00.000Z");
    assert.equal(P.dayKeyToEndIso("2026-12-01"), "2026-12-02T02:59:59.999Z");
    assert.equal(P.isoToDayKey("2026-12-02T02:59:59.999Z"), "2026-12-01");
    const s = (a: boolean, st: string | null, en: string | null) => P.promoStatus({ active: a, startAt: st, endAt: en }, NOW);
    assert.equal(s(true, null, null), "vigente");
    assert.equal(s(true, null, "2026-11-01T00:00:00Z"), "vencida");
    assert.equal(s(true, "2026-12-15T00:00:00Z", null), "programada");
    assert.equal(s(false, null, null), "inactiva");
  });
});

describe("promos dentro de runPublish", () => {
  function runSetup() {
    const t = setup();
    const store = createPublishStore(t.db, systemActor("test"));
    const deps = { store, client: t.site.client, fetchImpl: photoFetch, publicBaseUrl: BASE, now: () => NOW, newId: () => "run1", promos: t.repo.source };
    return { t, deps };
  }
  it("tabla vacía: la corrida no escribe nada de promos", async () => {
    const { t, deps } = runSetup();
    const out = await runPublish(deps, { trigger: "cron" });
    assert.equal(out.status, "ok");
    assert.equal(t.writes().length, 0);
  });
  it("publica los cambios de promos y los deja en el resumen", async () => {
    const { t, deps } = runSetup();
    await t.imp();
    const [row] = await t.repo.source.list();
    await t.repo.save(row.id, { ...row, terms: "Nuevas condiciones" });
    const out = await runPublish(deps, { trigger: "manual" });
    assert.ok(out.status === "ok");
    if (out.status === "ok") assert.equal(out.summary.promos?.status, "publicado");
    assert.deepEqual(t.writes().map((c) => c.body), [{ terms: "Nuevas condiciones" }]);
  });
  it("las corridas de un solo producto no tocan las promos", async () => {
    const { t, deps } = runSetup();
    await t.imp();
    const [row] = await t.repo.source.list();
    await t.repo.save(row.id, { ...row, terms: "Otra" });
    t.db.raw.prepare("INSERT INTO products (id, name, price_cents, image_url, is_active) VALUES ('p', 'p', 100, '', 1)").run();
    t.db.raw.prepare("INSERT INTO site_links (app_product_id, kind, site_id, site_variant_id) VALUES ('p', 'product', 'x', NULL)").run();
    await runPublish(deps, { trigger: "cambio", onlyAppProductIds: ["p"] });
    assert.equal(t.writes().length, 0);
  });
});
