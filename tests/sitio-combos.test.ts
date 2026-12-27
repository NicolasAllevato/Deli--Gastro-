import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { createTestDb } from "./helpers/sqlite-d1.ts";
import { systemActor } from "../src/lib/data/actor.ts";

const { createGambetaClient } = await import("../src/lib/gambeta/client.ts");
const { createPublishStore } = await import("../src/lib/data/site-publish.ts");
const { planCombos, previewCombos, publishCombos, comboSelectionSchema, COMBOS_PER_RUN } = await import("../src/lib/gambeta/combos-publish.ts");
const { planPublish } = await import("../src/lib/gambeta/publish-plan.ts");
const { bulkVisibilitySchema, bulkPatch } = await import("../src/lib/catalog/bulk-visibility.ts");

const cand = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id, name, priceCents: 1_000_000, imageUrl: "", isActive: true, showInSite: true, categoryName: "Promos", ...over,
});

describe("planCombos (puro)", () => {
  it("crea solo combos activos, visibles, sin vínculo y con precio", () => {
    const plan = planCombos({
      candidates: [
        cand("a", "COMBO PIZZAS X 2"),
        cand("b", "Muzzarella", { categoryName: "Pizzas" }), // no es combo
        cand("c", "Promo Lunes", { isActive: false }),
        cand("d", "Promo Martes", { showInSite: false }),
        cand("e", "Promo Miércoles", { priceCents: 0 }), // componente a $0: no es combo
        cand("f", "Promo Jueves"), // ya vinculado
      ],
      links: [{ appProductId: "f", siteId: "s9" }],
      promotions: [],
    });
    assert.deepEqual(plan.create.map((c) => [c.appProductId, c.price]), [["a", 10000]]);
    assert.deepEqual(plan.skipped.map((s) => s.appProductId).sort(), ["c", "d"]);
  });

  it("si el sitio ya tiene una promo con ese nombre sin vincular, la vincula en vez de crear otra", () => {
    const plan = planCombos({
      candidates: [cand("a", "Combo Rabona")],
      links: [],
      promotions: [{ id: "p1", name: "  combo  RABONA " }],
    });
    assert.equal(plan.create.length, 0);
    assert.deepEqual(plan.link.map((l) => [l.appProductId, l.siteId]), [["a", "p1"]]);
  });

  it("una promo del sitio ya vinculada a otro combo no se reutiliza", () => {
    const plan = planCombos({
      candidates: [cand("a", "Combo Rabona")],
      links: [{ appProductId: "z", siteId: "p1" }],
      promotions: [{ id: "p1", name: "Combo Rabona" }],
    });
    assert.equal(plan.create.length, 1);
  });

  it("dos combos con el mismo nombre: solo uno se da de alta", () => {
    const plan = planCombos({ candidates: [cand("a", "Combo X"), cand("b", "combo x")], links: [], promotions: [] });
    assert.equal(plan.create.length, 1);
    assert.equal(plan.skipped.length, 1);
  });
});

function fakeSite(promos: Array<{ id: string; name: string }> = [], opts: { failName?: string } = {}) {
  const posts: Array<Record<string, unknown>> = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const path = new URL(url).pathname.replace("/api/v1", "");
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (method === "GET" && path.startsWith("/promotions")) return json({ success: true, data: promos.map((p) => ({ ...p, active: true, items: [] })) });
    if (method === "GET") return json({ success: true, data: [] });
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    if (path === "/promotions" && method === "POST") {
      if (body.name === opts.failName) return json({ success: false, error: "no" }, 500);
      posts.push(body);
      return json({ success: true, data: { id: `new-${posts.length}` } }, 201);
    }
    return json({ success: false }, 404);
  }) as unknown as typeof fetch;
  return { client: createGambetaClient({ apiKey: "lg_clave_de_prueba", fetchImpl }), posts };
}

function setup(count: number, extra?: (db: ReturnType<typeof createTestDb>) => void) {
  const db = createTestDb();
  db.raw.prepare("INSERT INTO categories (id, name) VALUES ('cat', 'Promos')").run();
  for (let i = 0; i < count; i++) {
    db.raw.prepare("INSERT INTO products (id, category_id, name, price_cents, image_url, is_active) VALUES (?, 'cat', ?, 1500000, '', 1)").run(`p${i}`, `Promo ${String(i).padStart(2, "0")}`);
  }
  extra?.(db);
  const store = createPublishStore(db, systemActor("test"));
  const links = () => db.raw.prepare("SELECT app_product_id, kind, site_id FROM site_links ORDER BY app_product_id").all() as Array<{ app_product_id: string; kind: string; site_id: string }>;
  return { db, store, links };
}

const deps = (t: ReturnType<typeof setup>, client: ReturnType<typeof fakeSite>["client"]) => ({
  store: t.store, client, publicBaseUrl: "https://pub.r2.dev", now: () => new Date("2026-12-01T12:00:00Z"),
});

describe("alta de combos en el sitio", () => {
  it("la vista previa no escribe nada y cuenta la tanda", async () => {
    const t = setup(25);
    const s = fakeSite();
    const pv = await previewCombos(deps(t, s.client));
    assert.equal(pv.create.length, 25);
    assert.equal(pv.nextBatch, COMBOS_PER_RUN);
    assert.equal(pv.remaining, 5);
    assert.equal(s.posts.length, 0);
    assert.equal(t.links().length, 0);
  });

  it("da de alta una tanda como promoción, vincula como 'promotion' y deja el resto", async () => {
    const t = setup(25);
    const s = fakeSite();
    const r = await publishCombos(deps(t, s.client), "u1");
    assert.equal(r.created, COMBOS_PER_RUN);
    assert.equal(r.remaining, 5);
    assert.equal(r.status, "ok");
    assert.equal(s.posts.length, COMBOS_PER_RUN);
    assert.deepEqual(s.posts[0], { name: "Promo 00", active: true, channel: "ambos", price: 15000 });
    assert.ok(t.links().every((l) => l.kind === "promotion"));
    const r2 = await publishCombos(deps(t, s.client), "u1");
    assert.equal(r2.created, 5);
    assert.equal(r2.remaining, 0);
    const r3 = await publishCombos(deps(t, s.client), "u1");
    assert.equal(r3.created, 0); // idempotente: nada que crear
  });

  it("vincula la promo existente en lugar de duplicar, y un fallo no corta el resto", async () => {
    const t = setup(3);
    const s = fakeSite([{ id: "ya", name: "promo 00" }], { failName: "Promo 01" });
    const r = await publishCombos(deps(t, s.client), null);
    assert.equal(r.linked, 1);
    assert.equal(r.created, 1);
    assert.equal(r.errors.length, 1);
    assert.equal(r.status, "con_errores");
    assert.equal(t.links().find((l) => l.app_product_id === "p0")?.site_id, "ya");
  });

  it("show_in_site apagado: no se crea; ya vinculado, el plan de publicación lo oculta", () => {
    const t = setup(1, (db) => db.raw.prepare("UPDATE products SET show_in_site = 0").run());
    void t;
    const plan = planPublish({
      appProducts: [{ id: "p0", name: "Promo 00", priceCents: 1_500_000, imageUrl: "", isActive: true, showInSite: false }],
      links: [{ appProductId: "p0", kind: "promotion", siteId: "s1", siteVariantId: null, pushedImageUrl: null }],
      catalog: [],
      promotions: [{ id: "s1", name: "Promo 00", price: 15000, active: true, channel: "ambos", items: [] } as never],
      allowMassDeactivation: true,
    });
    assert.deepEqual(plan.ops[0]?.body, { active: false });
  });
});

describe("canal salón y delivery", () => {
  const app = [{ id: "p0", name: "Promo 00", priceCents: 1_500_000, imageUrl: "", isActive: true, showInSite: true }];
  const links = [{ appProductId: "p0", kind: "promotion" as const, siteId: "s1", siteVariantId: null, pushedImageUrl: null }];
  const promo = (channel: string | null) => [{ id: "s1", name: "Promo 00", price: 15000, active: true, channel, items: [] } as never];
  it("una promo vinculada en delivery pasa a «ambos»", () => {
    const plan = planPublish({ appProducts: app, links, catalog: [], promotions: promo("delivery") });
    assert.deepEqual(plan.ops[0]?.body, { channel: "ambos" });
  });
  it("sin canal definido también se completa, y con «ambos» no hay cambios", () => {
    assert.deepEqual(planPublish({ appProducts: app, links, catalog: [], promotions: promo(null) }).ops[0]?.body, { channel: "ambos" });
    assert.equal(planPublish({ appProducts: app, links, catalog: [], promotions: promo("ambos") }).ops.length, 0);
    for (const v of ["AMBOS", " ambos ", "Ambos"]) assert.equal(planPublish({ appProducts: app, links, catalog: [], promotions: promo(v) }).ops.length, 0, v);
  });
});

describe("cambio masivo de visibilidad", () => {
  const id = "6f1c8e0e-5b0a-4c63-9a52-1d1f6b1c2a3b";
  it("acepta ids y al menos un interruptor", () => {
    const ok = bulkVisibilitySchema.safeParse({ ids: [id], show_in_site: false });
    assert.ok(ok.success);
    assert.deepEqual(bulkPatch(ok.data), { show_in_site: false });
  });
  it("rechaza vacío, sin campos, de más y campos prohibidos (precio, activo)", () => {
    assert.ok(!bulkVisibilitySchema.safeParse({ ids: [], show_in_site: true }).success);
    assert.ok(!bulkVisibilitySchema.safeParse({ ids: [id] }).success);
    assert.ok(!bulkVisibilitySchema.safeParse({ ids: Array(101).fill(id), show_in_site: true }).success);
    assert.ok(!bulkVisibilitySchema.safeParse({ ids: [id], show_in_site: true, price: 1 }).success);
    assert.ok(!bulkVisibilitySchema.safeParse({ ids: [id], is_active: false }).success);
  });
});

describe("ruta de combos (contrato)", () => {
  const src = readFileSync(new URL("../src/app/api/admin/sitio/combos/route.ts", import.meta.url), "utf8");
  it("el POST rechaza sin confirm=true (400) antes de publicar, con admin y tope de pedidos", () => {
    const post = src.slice(src.indexOf("export async function POST"));
    assert.match(post, /guard\(req, 5\)/);
    assert.ok(post.indexOf("body?.confirm !== true") < post.indexOf("publishCombos("));
    assert.match(post, /status: 400/);
  });
  it("el GET solo previsualiza", () => {
    const get = src.slice(src.indexOf("export async function GET"), src.indexOf("export async function POST"));
    assert.ok(!get.includes("publishCombos("));
  });
});

describe("alta de combos con elección", () => {
  it("publica solo los elegidos; los repetidos cuentan una vez y los ajenos se avisan", async () => {
    const t = setup(3);
    const s = fakeSite();
    const r = await publishCombos(deps(t, s.client), "u1", ["p1", "p1", "no-existe"]);
    assert.equal(r.created, 1);
    assert.equal(r.remaining, 0);
    assert.equal(r.status, "ok");
    assert.deepEqual(s.posts.map((p) => p.name), ["Promo 01"]);
    assert.deepEqual(t.links().map((l) => l.app_product_id), ["p1"]);
    assert.ok(r.warnings.some((w) => w.startsWith("1 elegido")));
  });

  it("también limita las vinculaciones con promos existentes", async () => {
    const t = setup(2);
    const s = fakeSite([{ id: "ya", name: "promo 00" }]);
    const r = await publishCombos(deps(t, s.client), "u1", ["p1"]);
    assert.equal(r.linked, 0);
    assert.equal(r.created, 1);
    assert.deepEqual(t.links().map((l) => l.app_product_id), ["p1"]);
  });

  it("la tanda y lo que queda se cuentan sobre los elegidos", async () => {
    const t = setup(30);
    const s = fakeSite();
    const ids = Array.from({ length: 23 }, (_, i) => `p${i}`);
    const r = await publishCombos(deps(t, s.client), "u1", ids);
    assert.equal(r.created, COMBOS_PER_RUN);
    assert.equal(r.remaining, 3);
  });

  it("el cuerpo admite no mandar ids y rechaza lista vacía o con basura", () => {
    assert.ok(comboSelectionSchema.safeParse({ confirm: true }).success);
    assert.ok(comboSelectionSchema.safeParse({ confirm: true, appProductIds: ["p0"] }).success);
    for (const appProductIds of [[], [""], [5], "p0", null, Array(501).fill("p0")]) {
      assert.ok(!comboSelectionSchema.safeParse({ confirm: true, appProductIds }).success, JSON.stringify(appProductIds)?.slice(0, 40));
    }
  });

  it("la ruta valida los ids antes de publicar", () => {
    const src = readFileSync(new URL("../src/app/api/admin/sitio/combos/route.ts", import.meta.url), "utf8");
    assert.ok(src.indexOf("comboSelectionSchema.safeParse") > 0);
    assert.ok(src.indexOf("comboSelectionSchema.safeParse") < src.indexOf("publishCombos(await"));
  });
});

describe("aviso de combo sin foto", () => {
  it("se da de alta igual y queda el aviso", async () => {
    const t = setup(1);
    const s = fakeSite();
    const r = await publishCombos(deps(t, s.client), "u1");
    assert.equal(r.created, 1);
    assert.deepEqual(r.warnings, ["Promo 00: se creó sin foto porque el producto no tiene ninguna."]);
  });
});
