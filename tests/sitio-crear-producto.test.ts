import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTestDb } from "./helpers/sqlite-d1.ts";
import { systemActor } from "../src/lib/data/actor.ts";

const { createGambetaClient, extractCreatedProduct } = await import("../src/lib/gambeta/client.ts");
const { createPublishStore } = await import("../src/lib/data/site-publish.ts");
const { createProductOnSite, CreateProductError } = await import("../src/lib/gambeta/create-product.ts");

type Product = { id: string; name: string; created_at?: string };

/** Sitio falso: `/catalog` devuelve la categoría con `products`; `POST /products` responde `postBody` y agrega `creates` al catálogo. */
function fakeSite(opts: { products?: Product[]; postBody?: unknown; postStatus?: number; creates?: Product[] }) {
  const products: Product[] = [...(opts.products ?? [])];
  const calls: string[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const path = new URL(url).pathname.replace("/api/v1", "");
    calls.push(`${method} ${path}`);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (method === "GET") {
      return json({ success: true, data: [{ id: "c1", name: "Pizzas", channel_visibility: "ambos", active: true, products }] });
    }
    products.push(...(opts.creates ?? []));
    return json(opts.postBody ?? { success: true }, opts.postStatus ?? 201);
  }) as unknown as typeof fetch;
  return { client: createGambetaClient({ apiKey: "lg_clave_de_prueba", fetchImpl }), calls };
}

function setup() {
  const db = createTestDb();
  const store = createPublishStore(db, systemActor("test"));
  db.raw.prepare("INSERT INTO products (id, name, price_cents, image_url, is_active) VALUES ('a', 'Grande de calabresa', 1500000, '', 1)").run();
  const links = () => (db.raw.prepare("SELECT site_id FROM site_links WHERE app_product_id = 'a'").all() as Array<{ site_id: string }>).map((r) => r.site_id);
  return { store, links };
}

const input = { appProductId: "a", siteCategoryId: "c1" };
const deps = (t: ReturnType<typeof setup>, client: ReturnType<typeof fakeSite>["client"]) => ({
  store: t.store, client, publicBaseUrl: "https://pub.r2.dev", linkedBy: "u1", now: () => new Date("2026-11-30T12:00:00Z"),
});

describe("crear producto en el sitio", () => {
  it("formato normal: usa el id de la respuesta", async () => {
    const t = setup();
    const s = fakeSite({ postBody: { success: true, data: { id: "nuevo", name: "Calabresa", variants: [{ id: "v1", label: "Entera" }] } } });
    const r = await createProductOnSite(deps(t, s.client), input);
    assert.deepEqual([r.siteId, r.siteVariantId], ["nuevo", "v1"]);
    assert.deepEqual(t.links(), ["nuevo"]);
  });

  it("extractCreatedProduct acepta data.data y data.product", () => {
    assert.equal(extractCreatedProduct({ data: { id: "x", name: "N" } })?.id, "x");
    assert.equal(extractCreatedProduct({ product: { id: "y", name: "N" } })?.id, "y");
    assert.equal(extractCreatedProduct({ ok: true }), null);
  });

  it("respuesta 2xx con formato raro: vincula releyendo el catálogo (el más reciente, sin vínculo)", async () => {
    const t = setup();
    const s = fakeSite({
      products: [{ id: "otro", name: "Muzzarella" }],
      postBody: { ok: "creado" },
      creates: [{ id: "viejo", name: "Calabresa", created_at: "2026-11-01T10:00:00Z" }, { id: "reciente", name: "calabresa", created_at: "2026-11-30T11:59:00Z" }],
    });
    const r = await createProductOnSite(deps(t, s.client), input);
    assert.equal(r.siteId, "reciente");
    assert.deepEqual(t.links(), ["reciente"]);
    assert.deepEqual(s.calls.filter((c) => c.startsWith("POST")), ["POST /products"]);
  });

  it("respuesta 2xx que no es JSON: también vincula por relectura", async () => {
    const t = setup();
    const s = fakeSite({ postBody: "<html>ok</html>", creates: [{ id: "n1", name: "Calabresa" }] });
    assert.equal((await createProductOnSite(deps(t, s.client), input)).siteId, "n1");
  });

  it("formato raro y el producto no aparece: error claro, sin vínculo", async () => {
    const t = setup();
    const s = fakeSite({ postBody: { ok: "creado" } });
    await assert.rejects(
      createProductOnSite(deps(t, s.client), input),
      (e: unknown) => e instanceof CreateProductError && e.status === 502 && /Puede haberse creado/.test(e.message) && /a mano/.test(e.message),
    );
    assert.deepEqual(t.links(), []);
  });

  it("un error HTTP real del POST sigue siendo error y no vincula", async () => {
    const t = setup();
    const s = fakeSite({ postBody: { success: false, error: "categoría inválida" }, postStatus: 422 });
    await assert.rejects(createProductOnSite(deps(t, s.client), input), (e: unknown) => e instanceof CreateProductError && /rechaz/.test(e.message));
    assert.deepEqual(t.links(), []);
  });

  it("duplicado previo en la categoría: no hace POST y propone vincular", async () => {
    const t = setup();
    const s = fakeSite({ products: [{ id: "ya", name: "Calabresa" }] });
    await assert.rejects(
      createProductOnSite(deps(t, s.client), input),
      (e: unknown) => e instanceof CreateProductError && e.status === 409 && /Vinculá/.test(e.message),
    );
    assert.ok(!s.calls.some((c) => c.startsWith("POST")));
    assert.deepEqual(t.links(), []);
  });
});
