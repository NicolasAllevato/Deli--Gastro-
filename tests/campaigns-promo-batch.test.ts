/**
 * Promoción por tandas sobre D1 real (node:sqlite) y Meta simulado: lista congelada, tandas de 20 con reclamo por destinatario,
 * resultado por destinatario, frenado ante el límite de Meta y ventana de pedidos que lee el segmento. Nunca se llama a Meta.
 */
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createTestDb, actors } from "./helpers/sqlite-d1.ts";
import { executeD1Plan, type Plan } from "../src/lib/data/plan-sql.ts";

const { createFakeClient } = await import("../src/lib/demo/fake-client.ts");
const campaigns = await import("../src/lib/whatsapp/campaigns.ts");
const promo = await import("../src/lib/whatsapp/promo-campaign.ts");
const invite = await import("../src/lib/whatsapp/invite-campaign.ts");
const segments = await import("../src/lib/whatsapp/segments.ts");
const { WhatsAppApiError } = await import("../src/lib/whatsapp/client.ts");

let sqlite: ReturnType<typeof createTestDb>;
let db: ReturnType<typeof createFakeClient>;
const ordersReads: Array<{ filters: Array<{ column: string }> }> = [];

beforeEach(() => {
  sqlite = createTestDb();
  ordersReads.length = 0;
  db = createFakeClient({
    execute: async (plan) => {
      const p = plan as unknown as { table: string; filters: Array<{ column: string }> };
      if (p.table === "orders") ordersReads.push(p);
      return executeD1Plan(sqlite, actors.system, plan as unknown as Plan);
    },
    getUser: async () => null,
    signIn: async () => ({ error: { message: "no" } }),
    signOut: async () => {},
  });
});

const phone = (i: number) => `54911${String(2000000 + i)}`;
function seed(n: number) {
  for (let i = 0; i < n; i++) {
    sqlite.raw.prepare(`INSERT INTO clients (id, name, phone, phone_digits, wa_marketing_opt_in) VALUES (?, ?, ?, ?, 1)`).run(`c${i}`, `Cliente ${i}`, `+${phone(i)}`, phone(i).slice(-10));
    sqlite.raw.prepare(`INSERT INTO wa_conversations (id, client_phone, client_id) VALUES (?, ?, ?)`).run(`w${i}`, phone(i), `c${i}`);
  }
}

let wamidSeq = 0;
function meta(onSend?: (n: number) => void) {
  const sent: string[] = [];
  return {
    sent,
    wa: {
      listTemplates: async () => [{ name: "promocion", status: "APPROVED", category: "MARKETING", language: "es_AR" }],
      sendTemplate: async (to: string) => {
        onSend?.(sent.length + 1);
        sent.push(to);
        return `wamid.${++wamidSeq}`;
      },
    },
  };
}

const create = async (n: number) => {
  const recipients = await campaigns.resolveRecipients(db as never, { kind: "all" });
  assert.equal(recipients.length, n);
  return (await promo.createPromoCampaign(db as never, { name: "P", message: "Hay promo", segment: { kind: "all" }, recipients }))!;
};
const statuses = (id: string) =>
  Object.fromEntries((sqlite.raw.prepare(`SELECT status, COUNT(*) AS n FROM wa_campaign_recipients WHERE campaign_id = ? GROUP BY status`).all(id) as Array<{ status: string; n: number }>).map((r) => [r.status, r.n]));

describe("promoción por tandas", () => {
  it("congela la lista (kind promo) y envía 20 por tanda hasta terminar, con estado por destinatario", async () => {
    seed(45);
    const created = await create(45);
    assert.equal((sqlite.raw.prepare(`SELECT kind, status FROM wa_campaigns WHERE id = ?`).get(created.id) as { kind: string }).kind, "promo");
    const m = meta();
    const first = await invite.runInviteBatch(db as never, created.id, m.wa as never);
    assert.deepEqual({ state: first.state, processed: first.processed, pending: first.counts.pending }, { state: "running", processed: 20, pending: 25 });
    while ((await invite.runInviteBatch(db as never, created.id, m.wa as never)).state === "running") { /* hasta terminar */ }
    assert.deepEqual(statuses(created.id), { sent: 45 });
    assert.equal(new Set(m.sent).size, 45);
    const c = sqlite.raw.prepare(`SELECT status, sent, failed FROM wa_campaigns WHERE id = ?`).get(created.id) as Record<string, unknown>;
    assert.deepEqual({ ...c }, { status: "done", sent: 45, failed: 0 });
    assert.equal((sqlite.raw.prepare(`SELECT COUNT(*) AS n FROM wa_messages WHERE type = 'template'`).get() as { n: number }).n, 45);
  });

  it("es idempotente: tandas en paralelo no mandan dos veces al mismo destinatario", async () => {
    seed(30);
    const created = await create(30);
    const m = meta();
    await Promise.all([1, 2, 3].map(() => invite.runInviteBatch(db as never, created.id, m.wa as never)));
    while ((await invite.runInviteBatch(db as never, created.id, m.wa as never)).state === "running") { /* hasta terminar */ }
    assert.equal(m.sent.length, 30);
    assert.equal(new Set(m.sent).size, 30);
  });

  it("el límite de Meta frena la campaña y los que faltan quedan pendientes; «continuar» retoma sin repetir", async () => {
    seed(10);
    const created = await create(10);
    const limited = meta((n) => { if (n === 4) throw new WhatsAppApiError(429, "límite"); });
    const r = await invite.runInviteBatch(db as never, created.id, limited.wa as never);
    assert.deepEqual({ state: r.state, stopReason: r.stopReason }, { state: "stopped", stopReason: "limite" });
    assert.deepEqual(statuses(created.id), { sent: 3, pending: 7 });
    assert.equal(await invite.setInviteStopped(db as never, created.id, false), true);
    const ok = meta();
    while ((await invite.runInviteBatch(db as never, created.id, ok.wa as never)).state === "running") { /* hasta terminar */ }
    assert.equal(ok.sent.length, 7);
    assert.deepEqual(statuses(created.id), { sent: 10 });
  });

  it("deja afuera de la lista a quien repite teléfono o no tiene uno de 10 dígitos", async () => {
    const recipients = [
      { id: "a", name: "A", phone: "5491122223333" },
      { id: "b", name: "B", phone: "+54 9 11 2222-3333" },
      { id: "c", name: "C", phone: "1234" },
    ];
    sqlite.raw.prepare(`INSERT INTO clients (id, name) VALUES ('a', 'A')`).run();
    const created = await promo.createPromoCampaign(db as never, { name: "P", message: "m", segment: { kind: "all" }, recipients });
    assert.equal(created?.recipients, 1);
  });
});

describe("pedidos que lee el segmento", () => {
  it("«todos» y «nivel» no leen pedidos; «inactivos» y «frecuentes» solo los de su ventana", async () => {
    seed(2);
    await campaigns.resolveRecipients(db as never, { kind: "all" });
    await campaigns.resolveRecipients(db as never, { kind: "tier", tier: "Oro" });
    assert.equal(ordersReads.length, 0);
    await campaigns.resolveRecipients(db as never, { kind: "inactive", days: 30 });
    await campaigns.resolveRecipients(db as never, { kind: "frequent", minOrders: 2 });
    assert.equal(ordersReads.length, 2);
    assert.ok(ordersReads.every((p) => p.filters.some((f) => f.column === "created_at")));
    assert.deepEqual([segments.ordersWindowDays({ kind: "inactive", days: 90 }), segments.ordersWindowDays({ kind: "frequent", minOrders: 1 }), segments.ordersWindowDays({ kind: "all" })], [90, 60, null]);
  });

  it("el resultado no cambia: inactivo = sin pedidos en la ventana", async () => {
    seed(3);
    const ago = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
    const order = sqlite.raw.prepare(`INSERT INTO orders (id, client_id, status, items_desc, total_cents, channel, created_at) VALUES (?, ?, 'Finalizados', 'x', 100, 'web', ?)`);
    order.run("o0", "c0", ago(5));
    order.run("o1", "c1", ago(200));
    const ids = (await campaigns.resolveRecipients(db as never, { kind: "inactive", days: 30 })).map((r) => r.id).sort();
    assert.deepEqual(ids, ["c1", "c2"]);
  });
});

describe("promoción con plantilla propia", () => {
  const insertOwn = () =>
    sqlite.raw.prepare(`INSERT INTO wa_templates (id, name, label, category, body, footer, example_name) VALUES ('t1', 'promo_martes', 'Promo martes', 'MARKETING', '¡Hola {{1}}! Los martes hay 2x1 en pizzas grandes.', 'Respondé BAJA para no recibir más promociones.', 'Juan')`).run();

  const ownMeta = (status: string) => {
    const calls: Array<{ name: string; params: string[] }> = [];
    return {
      calls,
      wa: {
        listTemplates: async () => [{ name: "promo_martes", status, category: "MARKETING", language: "es_AR" }],
        sendTemplate: async (_to: string, name: string, _lang: string, params: string[]) => {
          calls.push({ name, params });
          return `wamid.own${calls.length}`;
        },
      },
    };
  };

  it("guarda template_name, manda solo el nombre y registra el cuerpo renderizado", async () => {
    seed(3);
    insertOwn();
    const recipients = await campaigns.resolveRecipients(db as never, { kind: "all" });
    const created = (await promo.createPromoCampaign(db as never, { name: "P", message: "Plantilla: Promo martes", segment: { kind: "all" }, recipients, templateName: "promo_martes" }))!;
    assert.equal((sqlite.raw.prepare(`SELECT template_name FROM wa_campaigns WHERE id = ?`).get(created.id) as { template_name: string }).template_name, "promo_martes");

    const m = ownMeta("APPROVED");
    while ((await invite.runInviteBatch(db as never, created.id, m.wa as never)).state === "running") { /* hasta terminar */ }
    assert.equal(m.calls.length, 3);
    for (const c of m.calls) {
      assert.equal(c.name, "promo_martes");
      assert.equal(c.params.length, 1);
      assert.match(c.params[0], /^Cliente$/);
    }
    const bodies = sqlite.raw.prepare(`SELECT body FROM wa_messages WHERE type = 'template'`).all() as Array<{ body: string }>;
    assert.equal(bodies.length, 3);
    assert.match(bodies[0].body, /^¡Hola Cliente! Los martes hay 2x1/);
  });

  it("frena la campaña si la plantilla propia no está aprobada", async () => {
    seed(2);
    insertOwn();
    const recipients = await campaigns.resolveRecipients(db as never, { kind: "all" });
    const created = (await promo.createPromoCampaign(db as never, { name: "P", message: "Plantilla: Promo martes", segment: { kind: "all" }, recipients, templateName: "promo_martes" }))!;
    const m = ownMeta("PENDING");
    const r = await invite.runInviteBatch(db as never, created.id, m.wa as never);
    assert.deepEqual({ state: r.state, stopReason: r.stopReason }, { state: "stopped", stopReason: "plantilla" });
    assert.equal(m.calls.length, 0);
  });

  it("sin template_name sigue usando la promoción de texto libre", async () => {
    seed(1);
    const created = await create(1);
    const m = meta();
    await invite.runInviteBatch(db as never, created.id, m.wa as never);
    assert.equal(m.sent.length, 1);
  });
});
