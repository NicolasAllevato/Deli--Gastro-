/** Interruptores Salón y Delivery de Catálogo → Productos: qué precios se mandan al sitio y qué queda en la app. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTestDb } from "./helpers/sqlite-d1.ts";
import { systemActor } from "../src/lib/data/actor.ts";

const { createPublishStore } = await import("../src/lib/data/site-publish.ts");
const { channelsOf, channelStates, setChannel, withChannels } = await import("../src/lib/gambeta/product-channels.ts");

const Perms = await import("../src/lib/auth/permissions.ts");

type P = { id?: string; variant_id: string | null; channel: string; amount: number | null; active: boolean };
const price = (id: string, channel: string, over: Partial<P> = {}): P => ({ id, variant_id: null, channel, amount: 100, active: true, ...over });
const summary = (list: P[]) => list.filter((p) => p.active).map((p) => `${p.variant_id ?? "-"}:${p.channel}:${p.amount}`).sort();

describe("precios por canal", () => {
  it("sumar Delivery a uno de Salón agrega el precio de la app", () => {
    assert.deepEqual(summary(withChannels([price("a", "salon")], null, { salon: true, delivery: true }, 120)), ["-:delivery:120", "-:salon:100"]);
  });
  it("sacar Salón de un precio compartido lo deja solo en Delivery", () => {
    const next = withChannels([price("a", "ambos")], null, { salon: false, delivery: true }, 100);
    assert.deepEqual([next.length, next[0]!.id, next[0]!.channel], [1, "a", "delivery"]);
  });
  it("sacar de las dos no borra nada: se apaga y al volver se reusa", () => {
    const off = withChannels([price("a", "salon"), price("b", "delivery")], null, { salon: false, delivery: false }, 100);
    assert.deepEqual(off.map((p) => [p.id, p.active]), [["a", false], ["b", false]]);
    assert.equal(withChannels(off, null, { salon: false, delivery: true }, 100).length, 2);
  });
  it("nunca quedan dos precios activos para la misma carta", () => {
    for (const want of [{ salon: true, delivery: true }, { salon: true, delivery: false }, { salon: false, delivery: true }]) {
      const next = withChannels([price("a", "ambos"), price("b", "delivery"), price("c", "salon", { active: false })], null, want, 100).filter((p) => p.active);
      for (const c of ["salon", "delivery"] as const) assert.equal(next.filter((p) => p.channel === c || p.channel === "ambos").length, want[c] ? 1 : 0, `${c} ${JSON.stringify(want)}`);
    }
  });
  it("no toca las otras variantes", () => {
    const porcion = price("p", "salon", { variant_id: "porcion" });
    const next = withChannels([price("g", "salon", { variant_id: "entera" }), porcion], "entera", { salon: true, delivery: true }, 100);
    assert.deepEqual(next.find((p) => p.id === "p"), porcion);
    assert.deepEqual(channelsOf(next, "porcion"), { salon: true, delivery: false });
  });
  it("un precio «Consultar» sin monto en la app sigue sin monto", () => {
    assert.equal(withChannels([price("a", "salon", { amount: null })], null, { salon: true, delivery: true }, 0).at(-1)!.amount, null);
  });
});

function setup(opts: { failOn?: string } = {}) {
  const db = createTestDb();
  const store = createPublishStore(db, systemActor("test"));
  const add = (id: string, name: string, link?: [string, string | null, string?], show = 1) => {
    db.raw.prepare("INSERT INTO products (id, name, price_cents, image_url, is_active, show_in_site) VALUES (?, ?, 1000000, '', 1, ?)").run(id, name, show);
    if (link) db.raw.prepare("INSERT INTO site_links (app_product_id, kind, site_id, site_variant_id) VALUES (?, ?, ?, ?)").run(id, link[2] ?? "product", link[0], link[1]);
  };
  add("grande", "Grande de muzzarella", ["s1", "v1"]);
  add("porcion", "Porcion de muzzarella", ["s1", "v2"]);
  add("flan", "Flan", ["s2", null], 0);
  add("promo", "Promo X", ["m1", null, "promotion"]);
  add("suelto", "Tostado");
  const catalog = [{ id: "c", name: "Carta", channel_visibility: "ambos", products: [
    { id: "s1", name: "Muzzarella", active: true, review_status: "ok", variants: [{ id: "v1", label: "Entera" }, { id: "v2", label: "Porción" }], prices: [
      { id: "p1", variant_id: "v1", channel: "salon", amount: 10000, active: true }, { id: "p2", variant_id: "v2", channel: "salon", amount: 3000, active: true }] },
    { id: "s2", name: "Flan", active: false, variants: [], prices: [{ id: "p3", variant_id: null, channel: "salon", amount: 5000, active: true }] },
  ] }];
  const puts: Array<{ id: string; body: { prices: P[]; active?: boolean; review_status?: string } }> = [];
  const client = { hasKey: true, getCatalog: async () => structuredClone(catalog), putProduct: async (id: string, body: never) => {
    if (id === opts.failOn) throw new Error("caído");
    puts.push({ id, body });
  } } as never;
  const shows: Array<[string, boolean]> = [];
  const deps = { store, client, setShowInSite: async (id: string, show: boolean) => void shows.push([id, show]), now: () => new Date("2027-01-02T12:00:00Z"), newId: () => "run" };
  const run = () => db.raw.prepare("SELECT ok, finished_at FROM site_publish_runs WHERE id = 'run'").get() as { ok: number; finished_at: string | null } | undefined;
  return { deps, store, puts, shows, catalog, run };
}

describe("poner y sacar productos de una carta", () => {
  it("estado inicial de cada producto", async () => {
    const t = setup();
    const states = channelStates(await t.store.listAppProducts(), await t.store.listLinks(), t.catalog as never);
    assert.deepEqual(states.grande, { kind: "product", salon: true, delivery: false });
    assert.deepEqual(states.flan, { kind: "product", salon: false, delivery: false });
    assert.deepEqual([states.promo!.kind, states.suelto!.kind], ["promotion", "missing"]);
  });
  it("avisa si el sitio muestra otro precio, y no avisa si coincide", async () => {
    const t = setup();
    const states = channelStates(await t.store.listAppProducts(), await t.store.listLinks(), t.catalog as never);
    assert.deepEqual(states.porcion, { kind: "product", salon: true, delivery: false, sitePrice: 3000 });
  });
  it("la ruta es solo del dueño", () => {
    for (const staff_role of ["gerente", "cajero"] as const) assert.equal(Perms.canAccessPath(Perms.staffAccessOf({ staff_role }), "/api/admin/sitio/canales", "PUT"), false);
  });
  it("la Grande pasa a Delivery y la Porción queda solo en Salón", async () => {
    const t = setup();
    const out = await setChannel(t.deps, { ids: ["grande"], channel: "delivery", on: true });
    assert.equal(out.status, "ok");
    assert.equal(t.puts.length, 1);
    assert.deepEqual(summary(t.puts[0]!.body.prices), ["v1:delivery:10000", "v1:salon:10000", "v2:salon:3000"]);
    assert.equal(t.puts[0]!.body.review_status, "ok");
    assert.deepEqual(t.shows, []);
    assert.equal(t.run()?.ok, 1);
  });
  it("uno oculto entra solo a la carta pedida", async () => {
    const t = setup();
    await setChannel(t.deps, { ids: ["flan"], channel: "delivery", on: true });
    assert.deepEqual(summary(t.puts[0]!.body.prices), ["-:delivery:10000"]);
    assert.equal(t.puts[0]!.body.active, true);
    assert.deepEqual(t.shows, [["flan", true]]);
  });
  it("sacar la última carta lo oculta sin esconder a la otra variante", async () => {
    const t = setup();
    await setChannel(t.deps, { ids: ["grande"], channel: "salon", on: false });
    assert.deepEqual(summary(t.puts[0]!.body.prices), ["v2:salon:3000"]);
    assert.equal(t.puts[0]!.body.active, undefined);
    assert.deepEqual(t.shows, [["grande", false]]);
  });
  it("en lote: un solo guardado por producto del sitio; promos y faltantes se saltean", async () => {
    const t = setup();
    const out = await setChannel(t.deps, { ids: ["grande", "porcion", "flan", "promo", "suelto"], channel: "delivery", on: true });
    assert.deepEqual(t.puts.map((p) => p.id).sort(), ["s1", "s2"]);
    assert.equal(out.status === "ok" && out.skipped, 2);
  });
  it("si el sitio falla en uno, avisa y sigue con el resto", async () => {
    const t = setup({ failOn: "s1" });
    const out = await setChannel(t.deps, { ids: ["grande", "flan"], channel: "delivery", on: true });
    assert.ok(out.status === "ok");
    assert.deepEqual([out.errors.map((e) => e.id), Object.keys(out.states)], [["grande"], ["flan"]]);
    assert.equal(t.run()?.ok, 0);
  });
  it("con una publicación en curso no guarda nada", async () => {
    const t = setup();
    await t.store.startRun("otra", "cron", "2027-01-02T11:59:50.000Z");
    assert.deepEqual(await setChannel(t.deps, { ids: ["grande"], channel: "delivery", on: true }), { status: "ocupado" });
    assert.equal(t.puts.length, 0);
  });
});
