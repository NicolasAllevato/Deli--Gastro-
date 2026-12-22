/**
 * Aviso «pedido_cancelado» y cancelación que llega de Fudo (webhook o venta vinculada): mismo camino `applyFudoStatus`,
 * con devolución de puntos canjeados y un solo aviso por pedido.
 */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createTestDb, actors } from "./helpers/sqlite-d1.ts";
import { executeD1Plan, type Plan } from "../src/lib/data/plan-sql.ts";

const { createFakeClient } = await import("../src/lib/demo/fake-client.ts");
const notify = await import("../src/lib/whatsapp/notify.ts");
const { TEMPLATES, templateByName, paramCount, renderPreview } = await import("../src/lib/whatsapp/templates.ts");
const { applyFudoStatus } = await import("../src/lib/fudo/status.ts");
const { shiftDay } = await import("../src/lib/courier-shift-day.ts");
const { cancelOrderBySystem } = await import("../src/lib/orders-create.ts");

interface Sent { template: string; params: string[] }

let sqlite: ReturnType<typeof createTestDb>;
let db: ReturnType<typeof createFakeClient>;
let sent: Sent[];
const CF_CONTEXT = Symbol.for("__cloudflare-context__");
const saved = { fetch: globalThis.fetch, token: process.env.WHATSAPP_ACCESS_TOKEN, phone: process.env.WHATSAPP_PHONE_NUMBER_ID };

beforeEach(() => {
  process.env.WHATSAPP_ACCESS_TOKEN = "token-de-prueba";
  process.env.WHATSAPP_PHONE_NUMBER_ID = "111222333";
  sent = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("/messages") && init?.body) {
      const body = JSON.parse(String(init.body)) as { template?: { name: string; components?: { parameters: { text: string }[] }[] } };
      sent.push({ template: body.template?.name ?? "texto", params: body.template?.components?.[0]?.parameters.map((p) => p.text) ?? [] });
    }
    return new Response(JSON.stringify({ messages: [{ id: `wamid.${sent.length}` }] }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  sqlite = createTestDb();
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

function seedOrder(channel: string, extra = "") {
  sqlite.raw.prepare(`INSERT INTO clients (id, name, phone, phone_digits, total_points) VALUES ('c', 'Juan Pérez', '+5491111110001', '1111110001', 100)`).run();
  sqlite.raw.prepare(`INSERT INTO wa_conversations (id, client_phone, client_id) VALUES ('w', '5491111110001', 'c')`).run();
  sqlite.raw.prepare(`INSERT INTO orders (id, client_id, status, items_desc, total_cents, channel, fulfillment, fudo_order_id, created_at) VALUES ('11111111-1111-4111-8111-111111111111', 'c', 'Recibidos', '1x Muzza', 500000, ?, 'delivery', 1606, ?)`)
    .run(channel, new Date().toISOString());
  if (extra) sqlite.raw.exec(extra);
}
const ID = "11111111-1111-4111-8111-111111111111";

describe("plantilla pedido_cancelado", () => {
  it("es de utilidad, no empieza ni termina en variable y tiene un ejemplo por variable", () => {
    const t = templateByName("pedido_cancelado")!;
    assert.ok(t && TEMPLATES.includes(t));
    assert.equal(t.category, "UTILITY");
    assert.equal(t.example.length, paramCount(t.body));
    assert.doesNotMatch(t.body, /^\{\{|\}\}$/);
    assert.equal(renderPreview(t, ["Ana", "#AB12"]), "¡Hola Ana! Tu pedido #AB12 fue cancelado. Si tenés alguna duda, respondé este mensaje y te ayudamos.");
  });
});

describe("aviso de cancelación", () => {
  it("notifyOrderEvent «Cancelado» manda pedido_cancelado con nombre y código, una sola vez", async () => {
    seedOrder("web");
    await notify.notifyOrderEvent(db as never, ID, "Cancelado");
    await notify.notifyOrderEvent(db as never, ID, "Cancelado");
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.template, "pedido_cancelado");
    assert.equal(sent[0]!.params[0], "Juan");
    assert.match(sent[0]!.params[1]!, /^#/);
  });

  it("un pedido nacido en Fudo no recibe el aviso", async () => {
    seedOrder("fudo");
    await notify.notifyOrderEvent(db as never, ID, "Cancelado");
    assert.equal(sent.length, 0);
  });
});

describe("cancelación que llega de Fudo a un pedido web", () => {
  it("ORDER-REJECTED por uuid: cancela, devuelve los puntos canjeados y avisa al cliente una sola vez", async () => {
    seedOrder("web", `INSERT INTO points_ledger (id, client_id, order_id, delta, description, idempotency_key) VALUES ('p1', 'c', '${ID}', -100, 'Canje de puntos', 'orden:${ID}:puntos');`);
    const result = await applyFudoStatus(db as never, { event: "ORDER-REJECTED", orderId: ID });
    assert.deepEqual(result, { applied: true, status: "Cancelado" });
    assert.equal((sqlite.raw.prepare("SELECT status FROM orders WHERE id = ?").get(ID) as { status: string }).status, "Cancelado");
    const refunds = sqlite.raw.prepare("SELECT delta FROM points_ledger WHERE order_id = ? AND delta > 0").all(ID) as Array<{ delta: number }>;
    assert.deepEqual(refunds.map((r) => r.delta), [100]);
    assert.deepEqual(sent.map((s) => s.template), ["pedido_cancelado"]);

    assert.deepEqual(await applyFudoStatus(db as never, { event: "ORDER-REJECTED", orderId: ID }), { applied: false, reason: "ignored" });
    assert.equal(sent.length, 1, "el reenvío no avisa de nuevo");
    assert.equal((sqlite.raw.prepare("SELECT COUNT(*) AS n FROM points_ledger WHERE delta > 0").get() as { n: number }).n, 1);
  });

  it("el id numérico solo busca entre los pedidos de la app, no entre los importados de Fudo", async () => {
    seedOrder("web");
    sqlite.raw.prepare(`INSERT INTO orders (id, status, items_desc, total_cents, channel, fudo_order_id) VALUES ('venta', 'Recibidos', 'x', 1000, 'fudo', 51512)`).run();
    assert.deepEqual(await applyFudoStatus(db as never, { event: "ORDER-CONFIRMED", fudoOrderId: 51512 }), { applied: false, reason: "not_found" });
    assert.deepEqual(await applyFudoStatus(db as never, { event: "ORDER-CONFIRMED", fudoOrderId: 1606 }), { applied: true, status: "En Preparación" });
  });

  it("si vienen uuid y número, manda el uuid", async () => {
    seedOrder("web");
    sqlite.raw.prepare(`INSERT INTO orders (id, status, items_desc, total_cents, channel, fudo_order_id) VALUES ('22222222-2222-4222-8222-222222222222', 'Recibidos', 'x', 1000, 'web', 777)`).run();
    await applyFudoStatus(db as never, { event: "ORDER-CONFIRMED", orderId: ID, fudoOrderId: 777 });
    const status = (id: string) => (sqlite.raw.prepare("SELECT status FROM orders WHERE id = ?").get(id) as { status: string }).status;
    assert.equal(status(ID), "En Preparación");
    assert.equal(status("22222222-2222-4222-8222-222222222222"), "Recibidos");
  });
});

describe("«En Camino» desde Fudo con asignación automática de repartidor", () => {
  function seedCourier(mode: string) {
    sqlite.raw.prepare("UPDATE orders SET delivery_address = 'Calle 1 123' WHERE id = ?").run(ID);
    sqlite.raw.exec(`INSERT INTO "user" (id, email, role, createdAt, updatedAt) VALUES ('u-rep', 'rep@x.test', 'repartidor', 'x', 'x');`);
    sqlite.raw.prepare("INSERT INTO courier_shifts (id, user_id, courier_name, shift_day, status) VALUES ('s1', 'u-rep', 'Diego', ?, 'approved')").run(shiftDay());
    sqlite.raw.prepare("INSERT INTO global_config (key, value) VALUES ('courier_assign_mode', ?)").run(JSON.stringify(mode));
  }
  const row = () => sqlite.raw.prepare("SELECT status, courier_name, courier_user_id FROM orders WHERE id = ?").get(ID) as Record<string, unknown>;

  it("en modo automático el delivery que sale sin repartidor se asigna y queda en la bitácora", async () => {
    seedOrder("web");
    seedCourier("automatico");
    assert.deepEqual(await applyFudoStatus(db as never, { event: "ORDER-READY-TO-DELIVER", orderId: ID }), { applied: true, status: "En Camino" });
    assert.deepEqual({ ...row() }, { status: "En Camino", courier_name: "Diego", courier_user_id: "u-rep" });
    assert.equal((sqlite.raw.prepare("SELECT COUNT(*) AS n FROM order_events WHERE order_id = ? AND event = 'assigned' AND detail = 'Diego'").get(ID) as { n: number }).n, 1);
    assert.deepEqual(sent.map((s) => s.template), ["pedido_en_camino"]);
    assert.equal(sent[0]!.params[2], "Diego");
  });

  it("en modo libre no asigna", async () => {
    seedOrder("web");
    seedCourier("libre");
    await applyFudoStatus(db as never, { event: "ORDER-READY-TO-DELIVER", orderId: ID });
    assert.equal(row().courier_name, null);
  });
});

describe("cierre de la venta en Fudo sobre un delivery de la app", () => {
  const count = (sql: string) => (sqlite.raw.prepare(sql).get() as { n: number }).n;
  const events = (name: string) => count(`SELECT COUNT(*) AS n FROM order_events WHERE order_id = '${ID}' AND event = '${name}'`);

  it("ORDER-CLOSED no finaliza ni suma puntos ni avisa «entregado»: deja una sola constancia aunque se repita", async () => {
    seedOrder("web");
    sqlite.raw.prepare("UPDATE orders SET status = 'En Camino' WHERE id = ?").run(ID);
    for (let i = 0; i < 3; i++) assert.deepEqual(await applyFudoStatus(db as never, { event: "ORDER-CLOSED", orderId: ID }), { applied: false, reason: "ignored" });
    assert.equal((sqlite.raw.prepare("SELECT status FROM orders WHERE id = ?").get(ID) as { status: string }).status, "En Camino");
    assert.equal(events("fudo_cerrado"), 1);
    assert.equal(count("SELECT COUNT(*) AS n FROM points_ledger"), 0);
    assert.deepEqual(sent, []);
  });

  it("un retiro sí se completa y acredita al cerrarse", async () => {
    seedOrder("web");
    sqlite.raw.prepare("UPDATE orders SET status = 'En Camino', fulfillment = 'pickup' WHERE id = ?").run(ID);
    assert.deepEqual(await applyFudoStatus(db as never, { event: "ORDER-CLOSED", orderId: ID }), { applied: true, status: "Finalizados" });
    assert.equal(count("SELECT COUNT(*) AS n FROM points_ledger WHERE delta > 0"), 1);
    assert.equal(events("fudo_cerrado"), 0);
  });
});

describe("venta anulada en Fudo con el pedido de la app ya «Finalizados»", () => {
  const num = (sql: string) => (sqlite.raw.prepare(sql).get() as { n: number }).n;
  const status = () => (sqlite.raw.prepare("SELECT status FROM orders WHERE id = ?").get(ID) as { status: string }).status;

  function seedDelivered(extra = "") {
    seedOrder(
      "web",
      `UPDATE orders SET status = 'Finalizados', delivered_at = '2026-12-22T21:00:00.000Z' WHERE id = '${ID}';
       INSERT INTO points_ledger (id, client_id, order_id, delta, description, idempotency_key) VALUES ('red', 'c', '${ID}', -100, 'Canje de puntos', 'orden:${ID}:puntos');
       INSERT INTO points_ledger (id, client_id, order_id, delta, description, idempotency_key) VALUES ('earn', 'c', '${ID}', 25, 'Puntos por pedido', 'earn:${ID}');
       ${extra}`,
    );
  }

  it("pasa a Cancelado, revierte lo ganado, devuelve lo canjeado una vez y avisa una vez", async () => {
    seedDelivered();
    assert.deepEqual(await applyFudoStatus(db as never, { event: "ORDER-REJECTED", orderId: ID }), { applied: true, status: "Cancelado" });
    assert.equal(status(), "Cancelado");
    assert.equal(num(`SELECT total_points AS n FROM clients WHERE id = 'c'`), 100, "100 (inicial) - 100 canje + 25 ganados + 100 devueltos - 25 revertidos");
    assert.deepEqual(sent.map((s) => s.template), ["pedido_cancelado"]);

    assert.deepEqual(await applyFudoStatus(db as never, { event: "ORDER-REJECTED", orderId: ID }), { applied: false, reason: "ignored" });
    assert.equal(num(`SELECT total_points AS n FROM clients WHERE id = 'c'`), 100);
    assert.equal(sent.length, 1);
  });

  it("si los puntos ganados ya se gastaron, revierte hasta lo que hay y no queda en negativo", async () => {
    seedDelivered();
    sqlite.raw.exec("DELETE FROM points_ledger WHERE id = 'red'");
    sqlite.raw.prepare("UPDATE clients SET total_points = 10 WHERE id = 'c'").run();
    await applyFudoStatus(db as never, { event: "ORDER-REJECTED", orderId: ID });
    assert.equal(status(), "Cancelado");
    assert.equal(num(`SELECT total_points AS n FROM clients WHERE id = 'c'`), 0);
  });

  it("Mercado Pago: no se reembolsa solo y queda la constancia de devolución manual", async () => {
    seedDelivered(`INSERT INTO payment_intents (id, client_id, channel, status, total_cents, snapshot, mp_payment_id, order_id, expires_at) VALUES ('pi', 'c', 'web', 'approved', 500000, '{}', 'mp-1', '${ID}', '2027-01-01T00:00:00.000Z');`);
    await applyFudoStatus(db as never, { event: "ORDER-REJECTED", orderId: ID });
    assert.equal(num("SELECT COUNT(*) AS n FROM order_events WHERE event = 'reembolso_manual'"), 1);
    assert.equal((sqlite.raw.prepare("SELECT status FROM payment_intents WHERE id = 'pi'").get() as { status: string }).status, "approved");
  });

  it("en un pedido abierto con pago de Mercado Pago el reembolso sigue siendo automático (se intenta)", async () => {
    seedOrder("web", `INSERT INTO payment_intents (id, client_id, channel, status, total_cents, snapshot, mp_payment_id, order_id, expires_at) VALUES ('pi', 'c', 'web', 'approved', 500000, '{}', 'mp-1', '${ID}', '2027-01-01T00:00:00.000Z');`);
    await applyFudoStatus(db as never, { event: "ORDER-REJECTED", orderId: ID });
    assert.equal(num("SELECT COUNT(*) AS n FROM order_events WHERE event = 'reembolso_manual'"), 0);
    const intent = sqlite.raw.prepare("SELECT status, refund_error FROM payment_intents WHERE id = 'pi'").get() as { status: string; refund_error: string | null };
    assert.ok(intent.status === "refunded" || intent.refund_error, "se intentó reembolsar");
  });

  it("cancelOrderBySystem sin la opción nunca cancela un «Finalizados» (MP y demás usos)", async () => {
    seedDelivered();
    assert.equal(await cancelOrderBySystem(db as never, ID, "mercadopago"), false);
    assert.equal(status(), "Finalizados");
  });

  it("un pedido nacido en Fudo ya finalizado no sale de ese estado por el webhook", async () => {
    seedOrder("fudo", `UPDATE orders SET status = 'Finalizados' WHERE id = '${ID}';`);
    assert.deepEqual(await applyFudoStatus(db as never, { event: "ORDER-REJECTED", orderId: ID }), { applied: false, reason: "ignored" });
  });
});
