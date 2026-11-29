/**
 * «Textos y logo» hacia el sitio: armado/diff, regla de no publicar con claves vacías, validación de /api/config,
 * «Traer del sitio» e integración en runPublish con fetch inyectado.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createTestDb } from "./helpers/sqlite-d1.ts";
import { systemActor } from "../src/lib/data/actor.ts";
import { createPublishStore } from "../src/lib/data/site-publish.ts";
import { createGambetaClient } from "../src/lib/gambeta/client.ts";
import { runPublish, previewPublish } from "../src/lib/gambeta/publish.ts";
import {
  SITE_LOGO_KEY, SITE_LOGO_SYNC_KEY, SITE_TEXTS_KEY, diffTexts, hasBrandData, importFromSite, planBrand, planLogo,
  previewTexts, publishTexts, siteTextsSchema, textsLine, textsPatchFrom, type TextsSource,
} from "../src/lib/gambeta/texts.ts";
import { SITE_PHOTO_HOST } from "../src/lib/gambeta/photos.ts";

const APP_BASE = "https://pub-app.r2.dev";
const APP_LOGO = `${APP_BASE}/logo.png`;
const SITE_LOGO = `https://${SITE_PHOTO_HOST}/brand/logo-header.webp`;
const SITE_NEW_LOGO = "https://www.la-gambeta.com/media/logo-nuevo.png";

const TEXTS = { hero_kicker: "Desde 1990", hero_lead: "Las mejores pizzas", marquee_items: ["Muzza", "Fugazzeta"], promos_note: "Válido hoy" };

describe("textos: armado y diff", () => {
  it("solo toma los campos cargados y recorta", () => {
    assert.deepEqual(textsPatchFrom({}), {});
    assert.deepEqual(textsPatchFrom({ [SITE_TEXTS_KEY]: { hero_kicker: "  Hola  ", hero_lead: "", marquee_items: [] } }), { hero_kicker: "Hola" });
    assert.deepEqual(textsPatchFrom({ [SITE_TEXTS_KEY]: TEXTS }), TEXTS);
  });

  it("un valor corrupto cuenta como nada cargado", () => {
    assert.deepEqual(textsPatchFrom({ [SITE_TEXTS_KEY]: "basura" }), {});
    assert.deepEqual(textsPatchFrom({ [SITE_TEXTS_KEY]: { hero_kicker: 5 } }), {});
  });

  it("diff: manda solo lo que difiere y nunca un campo vacío", () => {
    const site = { hero_kicker: "Desde 1990", hero_lead: "Otra", marquee_items: ["Muzza", "Fugazzeta"], promos_note: null };
    assert.deepEqual(diffTexts(TEXTS, site), { hero_lead: "Las mejores pizzas", promos_note: "Válido hoy" });
    assert.deepEqual(diffTexts({ hero_kicker: "Desde 1990" }, { hero_kicker: "x", hero_lead: "algo del sitio" }), { hero_kicker: "Desde 1990" });
    assert.deepEqual(diffTexts(TEXTS, { ...TEXTS }), {});
    assert.deepEqual(diffTexts({ marquee_items: ["a", "b"] }, { marquee_items: ["b", "a"] }), { marquee_items: ["a", "b"] });
  });
});

describe("logo: plan", () => {
  const cfg = { [SITE_LOGO_KEY]: APP_LOGO };
  it("sin logo en la app no hace nada", () => {
    assert.deepEqual(planLogo({}, { logo_url: SITE_LOGO }, APP_BASE), { kind: "none" });
  });
  it("logo de nuestro bucket distinto al del sitio: se sube", () => {
    assert.deepEqual(planLogo(cfg, { logo_url: SITE_LOGO }, APP_BASE), { kind: "upload", sourceUrl: APP_LOGO });
  });
  it("con el par app-sitio ya anotado no se vuelve a subir", () => {
    const synced = { ...cfg, [SITE_LOGO_SYNC_KEY]: { app: APP_LOGO, site: SITE_LOGO } };
    assert.deepEqual(planLogo(synced, { logo_url: SITE_LOGO }, APP_BASE), { kind: "none" });
    // Si alguien lo cambió en el sitio, la app manda.
    assert.equal(planLogo(synced, { logo_url: "https://otro/x.png" }, APP_BASE).kind, "upload");
  });
  it("un logo fuera de nuestro bucket queda como error", () => {
    assert.equal(planLogo({ [SITE_LOGO_KEY]: "https://malo.example/x.png" }, {}, APP_BASE).kind, "invalid");
  });
});

/** Sitio falso: GET /brand, PUT /site-texts, PUT /brand y POST /media; guarda las llamadas. */
function fakeSite(brand: Record<string, unknown>, opts: { failTexts?: boolean } = {}) {
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const path = String(url).replace("https://www.la-gambeta.com/api/v1", "");
    const method = init.method ?? "GET";
    calls.push({ method, path, body: init.body === undefined || init.body instanceof FormData ? undefined : JSON.parse(String(init.body)) });
    const json = (data: unknown) => new Response(JSON.stringify({ success: true, data }), { status: 200 });
    if (path === "/brand" && method === "GET") return json(brand);
    if (path === "/site-texts" && opts.failTexts) return new Response(JSON.stringify({ success: false, error: "no" }), { status: 500 });
    if (path === "/media") return json({ url: SITE_NEW_LOGO });
    if (path.startsWith("/catalog") || path.startsWith("/promotions")) return json([]);
    return json({});
  }) as unknown as typeof fetch;
  return { calls, client: createGambetaClient({ apiKey: "k", fetchImpl }) };
}

function memorySource(initial: Record<string, unknown>) {
  const config = { ...initial };
  const source: TextsSource = {
    readConfig: async () => ({ ...config }),
    writeConfig: async (rows) => { for (const r of rows) config[r.key] = r.value; },
  };
  return { config, source };
}

const imageFetch = (async () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "image/png" } })) as unknown as typeof fetch;
const ctx = { fetchImpl: imageFetch, publicBaseUrl: APP_BASE };

describe("publishTexts", () => {
  it("con las claves vacías no publica ni siquiera lee el sitio", async () => {
    const site = fakeSite({ hero_kicker: "algo" });
    const { source } = memorySource({});
    assert.equal(hasBrandData({}), false);
    const out = await publishTexts(site.client, source, ctx);
    assert.equal(out.status, "sin_cambios");
    assert.equal(site.calls.length, 0);
    assert.equal(textsLine(out), null);
  });

  it("publica solo los textos cargados que difieren y no toca el logo si no hay uno", async () => {
    const site = fakeSite({ hero_kicker: "Desde 1990", hero_lead: "vieja", marquee_items: null });
    const { source } = memorySource({ [SITE_TEXTS_KEY]: { hero_kicker: "Desde 1990", hero_lead: "Nueva", marquee_items: ["a"] } });
    const out = await publishTexts(site.client, source, ctx);
    assert.equal(out.status, "publicado");
    assert.deepEqual(out.fields, ["bajada", "marquesina"]);
    const put = site.calls.find((c) => c.method === "PUT")!;
    assert.equal(put.path, "/site-texts");
    assert.deepEqual(put.body, { hero_lead: "Nueva", marquee_items: ["a"] });
    assert.ok(!site.calls.some((c) => c.path === "/media" || c.path === "/brand" && c.method === "PUT"));
    assert.equal(textsLine(out), "Textos y logo: bajada, marquesina");
  });

  it("sube el logo a /media (brand), hace PUT /brand y anota el par; la segunda corrida no repite", async () => {
    const site = fakeSite({ logo_url: SITE_LOGO });
    const { config, source } = memorySource({ [SITE_LOGO_KEY]: APP_LOGO });
    const out = await publishTexts(site.client, source, ctx);
    assert.deepEqual(out, { status: "publicado", fields: ["logo"] });
    assert.ok(site.calls.some((c) => c.path === "/media" && c.method === "POST"));
    assert.deepEqual(site.calls.find((c) => c.path === "/brand" && c.method === "PUT")!.body, { logo_url: SITE_NEW_LOGO });
    assert.deepEqual(config[SITE_LOGO_SYNC_KEY], { app: APP_LOGO, site: SITE_NEW_LOGO });

    const again = fakeSite({ logo_url: SITE_NEW_LOGO });
    const second = await publishTexts(again.client, source, ctx);
    assert.equal(second.status, "sin_cambios");
    assert.ok(!again.calls.some((c) => c.method !== "GET"));
  });

  it("un error del sitio no lanza y queda en el resultado", async () => {
    const site = fakeSite({}, { failTexts: true });
    const { source } = memorySource({ [SITE_TEXTS_KEY]: { hero_kicker: "x" } });
    const out = await publishTexts(site.client, source, ctx);
    assert.equal(out.status, "error");
    assert.match(textsLine(out)!, /^Textos y logo: /);
  });

  it("previewTexts informa sin escribir nada", async () => {
    const site = fakeSite({});
    const { source } = memorySource({ [SITE_TEXTS_KEY]: { hero_kicker: "x" }, [SITE_LOGO_KEY]: APP_LOGO });
    const out = await previewTexts(site.client, source, ctx);
    assert.deepEqual(out.fields, ["lema", "logo"]);
    assert.ok(!site.calls.some((c) => c.method !== "GET"));
  });
});

describe("importFromSite («Traer del sitio»)", () => {
  const brand = { logo_url: SITE_LOGO, hero_kicker: "Desde 1990", hero_lead: "Pizzas", marquee_items: ["Muzza"], promos_note: null };
  const importFetch = (async () => new Response(new Uint8Array([9]), { status: 200, headers: { "content-type": "image/webp" } })) as unknown as typeof fetch;

  it("copia textos y logo a la app y anota el par para no volver a subirlo", async () => {
    const site = fakeSite(brand);
    const { config, source } = memorySource({});
    const out = await importFromSite(site.client, source, { ...ctx, fetchImpl: importFetch, storeLogo: async () => `${APP_BASE}/copia.webp` });
    assert.deepEqual(out.imported, ["lema", "bajada", "marquesina", "logo"]);
    assert.deepEqual(config[SITE_TEXTS_KEY], { hero_kicker: "Desde 1990", hero_lead: "Pizzas", marquee_items: ["Muzza"] });
    assert.equal(config[SITE_LOGO_KEY], `${APP_BASE}/copia.webp`);
    // Recién importado: no hay nada que publicar.
    assert.deepEqual(planBrand(config, brand, APP_BASE).texts, {});
    assert.equal(planBrand(config, brand, APP_BASE).logo.kind, "none");
    assert.ok(!site.calls.some((c) => c.method !== "GET"));
  });

  it("no pisa lo que la app ya tiene cargado", async () => {
    const site = fakeSite(brand);
    const { config, source } = memorySource({ [SITE_TEXTS_KEY]: { hero_kicker: "Mío" }, [SITE_LOGO_KEY]: APP_LOGO });
    const out = await importFromSite(site.client, source, { ...ctx, fetchImpl: importFetch, storeLogo: async () => "x" });
    assert.deepEqual(out.imported, ["bajada", "marquesina"]);
    assert.equal((config[SITE_TEXTS_KEY] as { hero_kicker: string }).hero_kicker, "Mío");
    assert.equal(config[SITE_LOGO_KEY], APP_LOGO);
  });

  it("si no se puede copiar el logo trae los textos y avisa", async () => {
    const site = fakeSite(brand);
    const { config, source } = memorySource({});
    const out = await importFromSite(site.client, source, { ...ctx, fetchImpl: importFetch, storeLogo: null });
    assert.ok(out.imported.includes("lema") && !out.imported.includes("logo"));
    assert.match(out.warnings[0], /^Logo:/);
    assert.ok(!(SITE_LOGO_KEY in config));
  });
});

describe("validación de /api/config", () => {
  it("sitio_textos: largos y marquesina", () => {
    assert.equal(siteTextsSchema.safeParse(TEXTS).success, true);
    assert.equal(siteTextsSchema.safeParse({}).success, true);
    assert.equal(siteTextsSchema.safeParse({ hero_kicker: "x".repeat(201) }).success, false);
    assert.equal(siteTextsSchema.safeParse({ hero_lead: "x".repeat(301) }).success, false);
    assert.equal(siteTextsSchema.safeParse({ promos_note: "x".repeat(501) }).success, false);
    assert.equal(siteTextsSchema.safeParse({ marquee_items: Array.from({ length: 13 }, () => "a") }).success, false);
    assert.equal(siteTextsSchema.safeParse({ marquee_items: ["x".repeat(81)] }).success, false);
    assert.equal(siteTextsSchema.safeParse({ marquee_items: [""] }).success, false);
    assert.equal(siteTextsSchema.safeParse({ otro: "campo" }).success, false);
  });
});

describe("integración en runPublish", () => {
  function setup(config: Record<string, unknown>, brand: Record<string, unknown>) {
    const db = createTestDb();
    const store = createPublishStore(db, systemActor("test"));
    const site = fakeSite(brand);
    const mem = memorySource(config);
    const deps = {
      store, client: site.client, fetchImpl: imageFetch, publicBaseUrl: APP_BASE, texts: mem.source,
      now: () => new Date("2026-11-29T12:00:00Z"), newId: () => "run1",
    };
    return { db, site, mem, deps };
  }

  it("la corrida completa publica textos y logo y los deja en el resumen", async () => {
    const t = setup({ [SITE_TEXTS_KEY]: { hero_kicker: "Nuevo" }, [SITE_LOGO_KEY]: APP_LOGO }, { logo_url: SITE_LOGO });
    const out = await runPublish(t.deps, { trigger: "manual" });
    assert.ok(out.status === "ok");
    assert.deepEqual(out.summary.texts, { status: "publicado", fields: ["lema", "logo"] });
    const run = t.db.raw.prepare("SELECT summary FROM site_publish_runs").get() as { summary: string };
    assert.equal(JSON.parse(run.summary).texts.status, "publicado");
  });

  it("con las claves vacías la corrida no escribe nada de textos en el sitio", async () => {
    const t = setup({}, { hero_kicker: "del sitio", logo_url: SITE_LOGO });
    const out = await runPublish(t.deps, { trigger: "cron" });
    assert.ok(out.status === "ok");
    assert.ok(!t.site.calls.some((c) => c.path === "/site-texts" || c.path === "/brand" || c.path === "/media"));
  });

  it("un error de textos cuenta como error de la corrida sin cortar lo demás", async () => {
    const t = setup({ [SITE_LOGO_KEY]: "https://malo.example/x.png" }, {});
    const out = await runPublish(t.deps, { trigger: "manual" });
    assert.equal(out.status, "con_errores");
    assert.ok(out.status === "con_errores" && out.summary.errorList.some((e) => e.name === "Textos y logo"));
  });

  it("la vista previa suma la línea «Textos y logo»", async () => {
    const t = setup({ [SITE_TEXTS_KEY]: { promos_note: "Nota" } }, {});
    const plan = await previewPublish(t.deps);
    assert.ok(plan.lines.includes("Textos y logo: nota de promociones"));
    assert.equal(plan.texts?.status, "publicado");
  });
});
