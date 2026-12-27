/** Lector del catálogo público del sitio: formato, caché corta, tiempo máximo y falla sin romper. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createSiteCatalogReader } from "../workers/whatsapp-bot/src/orders/site-catalog.ts";
import { FIXTURE_SITE_PRODUCTS, FIXTURE_SITE_PROMOS } from "./helpers/site-data.ts";

const catalogBody = { success: true, data: [{ name: "Pizzas", products: FIXTURE_SITE_PRODUCTS.map((p) => ({ ...p, active: true })) }] };
const promoBody = {
  success: true,
  data: FIXTURE_SITE_PROMOS.map((p) => ({ id: p.id, name: p.name, active: true, items: p.items.map((i) => ({ product: i.name ? { name: i.name } : null, notes: i.notes, choice_group: i.choice ? "x" : null })) })),
};

function fakeFetch(plan: { catalog?: unknown; promos?: unknown; status?: number; hang?: boolean } = {}) {
  const urls: string[] = [];
  const impl = (async (url: string, init?: RequestInit) => {
    urls.push(String(url));
    if (plan.hang) return new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("abort"))));
    const body = String(url).endsWith("/catalog") ? plan.catalog ?? catalogBody : plan.promos ?? promoBody;
    return new Response(JSON.stringify(body), { status: plan.status ?? 200 });
  }) as unknown as typeof fetch;
  return { impl, urls };
}

describe("catálogo público del sitio", () => {
  it("lee productos con variantes y promos con sus ítems (marcando los que elige el cliente)", async () => {
    const f = fakeFetch();
    const catalog = await createSiteCatalogReader({ fetchImpl: f.impl })();
    assert.equal(catalog?.promos.length, 11);
    assert.equal(catalog?.products.find((p) => p.name === "Muzzarella")?.variants.map((v) => v.label).join(), "Entera,Porción");
    assert.deepEqual(catalog?.promos.find((p) => p.name === "Bombazo al ángulo")?.items, [{ name: "Muzzarella", choice: false }, { name: "Empanadas", choice: true }]);
    assert.deepEqual(f.urls.sort(), ["https://www.la-gambeta.com/api/public/catalog", "https://www.la-gambeta.com/api/public/promotions"]);
  });

  it("la lectura buena se guarda un rato; vencida, se vuelve a pedir", async () => {
    const f = fakeFetch();
    let now = 0;
    const read = createSiteCatalogReader({ fetchImpl: f.impl, now: () => now, ttlMs: 1000 });
    await read();
    await read();
    assert.equal(f.urls.length, 2);
    now = 1500;
    await read();
    assert.equal(f.urls.length, 4);
  });

  it("lecturas simultáneas comparten un solo pedido al sitio", async () => {
    const f = fakeFetch();
    const read = createSiteCatalogReader({ fetchImpl: f.impl });
    await Promise.all([read(), read(), read()]);
    assert.equal(f.urls.length, 2);
  });

  it("si el sitio falla, devuelve null y no insiste en cada turno (pero sí pasado un rato)", async () => {
    const f = fakeFetch({ status: 500 });
    let now = 0;
    const read = createSiteCatalogReader({ fetchImpl: f.impl, now: () => now, failTtlMs: 1000 });
    assert.equal(await read(), null);
    assert.equal(await read(), null);
    assert.equal(f.urls.length, 2);
    now = 2000;
    await read();
    assert.equal(f.urls.length, 4);
  });

  it("si el sitio no responde a tiempo, corta y devuelve null", async () => {
    const f = fakeFetch({ hang: true });
    assert.equal(await createSiteCatalogReader({ fetchImpl: f.impl, timeoutMs: 20 })(), null);
  });

  it("una respuesta con otro formato no se toma", async () => {
    const f = fakeFetch({ catalog: { success: false } });
    assert.equal(await createSiteCatalogReader({ fetchImpl: f.impl })(), null);
    const g = fakeFetch({ catalog: { success: true, data: "x" } });
    assert.equal(await createSiteCatalogReader({ fetchImpl: g.impl })(), null);
  });
});
