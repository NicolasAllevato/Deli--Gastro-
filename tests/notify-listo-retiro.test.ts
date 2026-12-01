/**
 * Avisos al cliente de un retiro en el local: «En Camino» manda `pedido_listo_retiro` (nunca `pedido_en_camino`, que habla del
 * repartidor) y las plantillas «en preparación» y «entregado» (que mencionan envío) no salen. El envío no debe romper el cambio de estado.
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createTestDb, actors } from "./helpers/sqlite-d1.ts";
import { executeD1Plan, type Plan } from "../src/lib/data/plan-sql.ts";

const { createFakeClient } = await import("../src/lib/demo/fake-client.ts");
const notify = await import("../src/lib/whatsapp/notify.ts");
const { TEMPLATES, templateByName, paramCount } = await import("../src/lib/whatsapp/templates.ts");
const { statusLabelFor } = await import("../src/lib/fulfillment.ts");

interface Sent { template: string; params: string[] }

let sqlite: ReturnType<typeof createTestDb>;
let db: ReturnType<typeof createFakeClient>;
let sent: Sent[];
let metaStatus = 200;
const CF_CONTEXT = Symbol.for("__cloudflare-context__");
const saved = { fetch: globalThis.fetch, token: process.env.WHATSAPP_ACCESS_TOKEN, phone: process.env.WHATSAPP_PHONE_NUMBER_ID };

beforeEach(() => {
  process.env.WHATSAPP_ACCESS_TOKEN = "token-de-prueba";
  process.env.WHATSAPP_PHONE_NUMBER_ID = "111222333";
  sent = [];
  metaStatus = 200;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("/messages") && init?.body) {
      const body = JSON.parse(String(init.body)) as { template?: { name: string; components?: { parameters: { text: string }[] }[] } };
      sent.push({ template: body.template?.name ?? "texto", params: body.template?.components?.[0]?.parameters.map((p) => p.text) ?? [] });
    }
    return new Response(JSON.stringify({ messages: [{ id: `wamid.${sent.length}` }] }), { status: metaStatus, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  sqlite = createTestDb();
  // La config de WhatsApp se lee de D1 (binding de Cloudflare simulado); sin filas guardadas gana el entorno.
  (globalThis as Record<symbol, unknown>)[CF_CONTEXT] = { env: { DB: sqlite }, ctx: {}, cf: {} };
  db = createFakeClient({
    execute: async (plan) => executeD1Plan(sqlite, actors.system, plan as unknown as Plan),
    getUser: async () => null,
    signIn: async () => ({ error: { message: "no" } }),
    signOut: async () => {},
  });
});

afterEach(() => {
  delete (globalThis as Record<symbol, unknown>)[CF_CONTEXT];
  globalThis.fetch = saved.fetch;
  for (const [key, value] of [["WHATSAPP_ACCESS_TOKEN", saved.token], ["WHATSAPP_PHONE_NUMBER_ID", saved.phone]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function seedOrder(fulfillment: "delivery" | "pickup", clientName = "Juan Pérez") {
  sqlite.raw.prepare(`INSERT INTO clients (id, name, phone, phone_digits) VALUES ('c', ?, '+5491111110001', '1111110001')`).run(clientName);
  sqlite.raw.prepare(`INSERT INTO wa_conversations (id, client_phone, client_id) VALUES ('w', '5491111110001', 'c')`).run();
  sqlite.raw.prepare(`INSERT INTO orders (id, client_id, status, items_desc, total_cents, channel, fulfillment, created_at) VALUES ('o1', 'c', 'En Camino', '1x Muzza', 500000, 'web', ?, ?)`)
    .run(fulfillment, new Date().toISOString());
}

describe("plantilla pedido_listo_retiro", () => {
  it("está definida, es de utilidad y su ejemplo coincide con las variables", () => {
    const t = templateByName("pedido_listo_retiro");
    assert.ok(t);
    assert.equal(t.category, "UTILITY");
    assert.equal(t.example.length, paramCount(t.body));
    assert.deepEqual(t.example, ["Juan", "#A1B2C3D4", "Paraguay 4402"]);
    assert.ok(TEMPLATES.some((x) => x.name === "pedido_listo_retiro"));
  });
});

describe("avisos de un retiro", () => {
  it("«En Camino» manda pedido_listo_retiro con nombre, código y dirección del local, y no pedido_en_camino", async () => {
    seedOrder("pickup");
    await notify.notifyOrderEvent(db as never, "o1", "En Camino");
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.template, "pedido_listo_retiro");
    assert.equal(sent[0]!.params.length, 3);
    assert.equal(sent[0]!.params[0], "Juan");
    assert.match(sent[0]!.params[1]!, /^#/);
    assert.equal(sent[0]!.params[2], "Paraguay 4402");
  });

  it("sin nombre usable saluda a «cliente»", async () => {
    seedOrder("pickup", "PRUEBA");
    await notify.notifyOrderEvent(db as never, "o1", "En Camino");
    assert.equal(sent[0]!.params[0], "cliente");
  });

  it("«En preparación» y «Finalizados» usan las plantillas de retiro", async () => {
    seedOrder("pickup");
    await notify.notifyOrderEvent(db as never, "o1", "En Preparación");
    await notify.notifyOrderEvent(db as never, "o1", "Finalizados");
    assert.deepEqual(sent.map((s) => s.template), ["en_preparacion_retiro", "pedido_retirado"]);
  });

  it("la confirmación de un retiro usa confirmacion_retiro con la dirección del local", async () => {
    seedOrder("pickup");
    await notify.notifyOrderEvent(db as never, "o1", "created");
    assert.equal(sent[0]!.template, "confirmacion_retiro");
    assert.equal(sent[0]!.params[3], "Paraguay 4402");
  });

  it("las plantillas de retiro tienen un ejemplo por variable", () => {
    for (const name of ["confirmacion_retiro", "en_preparacion_retiro", "pedido_retirado"]) {
      const t = templateByName(name);
      assert.ok(t, name);
      assert.equal(t.example.length, paramCount(t.body), name);
    }
  });

  it("si Meta rechaza el envío no lanza (no rompe el cambio de estado)", async () => {
    seedOrder("pickup");
    metaStatus = 400;
    await assert.doesNotReject(notify.notifyOrderEvent(db as never, "o1", "En Camino"));
  });

  it("un envío a domicilio sigue igual: en preparación / en camino / entregado", async () => {
    seedOrder("delivery");
    await notify.notifyOrderEvent(db as never, "o1", "En Preparación");
    await notify.notifyOrderEvent(db as never, "o1", "En Camino");
    await notify.notifyOrderEvent(db as never, "o1", "Finalizados");
    assert.deepEqual(sent.map((s) => s.template), ["pedido_en_preparacion", "pedido_en_camino", "pedido_entregado"]);
    assert.equal(sent[1]!.params[2], "nuestro repartidor");
  });
});

describe("lista de pedidos del portal", () => {
  it("un retiro muestra «Listo para retirar» y «Retirado»; el resto de estados y los envíos no cambian", () => {
    const pickup = { fulfillment: "pickup" };
    assert.equal(statusLabelFor(pickup, "En Camino"), "Listo para retirar");
    assert.equal(statusLabelFor(pickup, "Finalizados"), "Retirado");
    assert.equal(statusLabelFor(pickup, "En Preparación"), "En Preparación");
    assert.equal(statusLabelFor({ fulfillment: "delivery" }, "En Camino"), "En Camino");
    assert.equal(statusLabelFor({}, "Finalizados"), "Finalizados");
  });
});
