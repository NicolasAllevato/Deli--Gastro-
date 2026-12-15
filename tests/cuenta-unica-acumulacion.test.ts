/**
 * Cuenta única de punta a punta sobre D1 real: compra por el portal + compra por WhatsApp (tras vincular) suman en la MISMA cuenta,
 * el canje y el saldo se descuentan una sola vez, y el Worker prefiere la cuenta verificada para conversaciones nuevas y para el perfil.
 */
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createTestDb } from "./helpers/sqlite-d1.ts";

const link = await import("../src/lib/data/client-link.ts");
const { d1InboundRepo, d1BotRepo } = await import("../workers/whatsapp-bot/src/repo/d1.ts");

const PHONE = "5491155551234";
const TAIL = "1155551234";
const SECRET = "s";
const T0 = new Date("2026-12-14T15:00:00.000Z");
const opts = (ms = 0) => ({ secret: SECRET, now: () => new Date(T0.getTime() + ms) });
const ana = { kind: "cliente", userId: "u-ana" } as const;

let db: ReturnType<typeof createTestDb>;
type Row = Record<string, unknown>;
const one = (sql: string, ...p: Array<string | number | null>): Row => ({ ...(db.raw.prepare(sql).get(...p) as Row) });

beforeEach(async () => {
  db = createTestDb();
  db.raw.exec(`INSERT INTO "user" (id, email, role, createdAt, updatedAt) VALUES ('u-ana', 'ana@x.test', 'cliente', 'x', 'x')`);
  db.raw.exec(`INSERT INTO clients (id, user_id, name, phone, phone_digits) VALUES ('acc', 'u-ana', 'Ana Pérez', '+5491100000000', '1100000000')`);
  db.raw.exec(`INSERT INTO clients (id, name, phone, phone_digits) VALUES ('wa1', 'Ana WA', '${PHONE}', '${TAIL}')`);
  db.raw.exec(`INSERT INTO clients (id, name, phone, phone_digits, source, fudo_customer_id) VALUES ('fd1', 'Ana Fudo', '${PHONE}', '${TAIL}', 'fudo', 9)`);
  db.raw.exec(`INSERT INTO wa_conversations (id, client_phone, client_id) VALUES ('conv1', '${PHONE}', 'wa1')`);
  // Historial previo: puntos y saldo en la ficha de WhatsApp, un pedido de Fudo con sus puntos y una compra del portal en la cuenta.
  db.raw.exec(`INSERT INTO orders (id, client_id, items_desc, total_cents, channel) VALUES ('o-fudo', 'fd1', 'Fugazza', 100000, 'fudo'), ('o-wa', 'wa1', 'Muzza', 100000, 'whatsapp'), ('o-web', 'acc', 'Napolitana', 100000, 'web')`);
  db.raw.exec(`INSERT INTO order_items (id, order_id, name, qty, unit_price_cents) VALUES ('i1', 'o-wa', 'Muzza', 2, 50000)`);
  db.raw.exec(`INSERT INTO points_ledger (id, client_id, order_id, delta, description, idempotency_key) VALUES ('p1', 'wa1', 'o-wa', 100, 'compra wa', 'earn:o-wa'), ('p2', 'fd1', 'o-fudo', 30, 'fudo', 'earn:o-fudo'), ('p3', 'acc', 'o-web', 60, 'compra web', 'earn:o-web')`);
  db.raw.exec(`INSERT INTO credit_ledger (id, client_id, delta_cents, motivo, idempotency_key) VALUES ('c1', 'wa1', 300000, 'reclamo', 'k1')`);

  const code = await link.createLinkCode(db, ana, opts());
  assert.ok(code.ok);
  await link.askLink(db, { conversationId: "conv1", code: code.code }, opts(1000));
  db.raw.exec(`INSERT INTO wa_messages (id, conversation_id, direction, type, body, created_at) VALUES ('q1', 'conv1', 'out', 'text', 'Para seguir, respondé VINCULAR.', '${new Date(T0.getTime() + 1100).toISOString()}')`);
  assert.equal((await link.answerLink(db, { conversationId: "conv1", answer: "yes" }, opts(2000))).kind, "confirmed");
  assert.equal((await link.confirmLink(db, ana, opts(3000))).kind, "linked");
});

describe("acumulación en la cuenta única", () => {
  it("tras vincular, la compra de WhatsApp y la del portal suman en la misma cuenta", () => {
    assert.equal(one("SELECT total_points AS p FROM clients WHERE id = 'acc'").p, 190);
    // El pedido de WhatsApp nuevo se asienta contra la ficha de la conversación (la cuenta) y suma por el trigger.
    const conv = one("SELECT client_id AS c FROM wa_conversations WHERE id = 'conv1'").c as string;
    assert.equal(conv, "acc");
    db.raw.exec(`INSERT INTO orders (id, client_id, items_desc, total_cents, channel) VALUES ('o-wa2', '${conv}', 'Muzza', 100000, 'whatsapp')`);
    db.raw.exec(`INSERT INTO points_ledger (id, client_id, order_id, delta, description, idempotency_key) VALUES ('p4', '${conv}', 'o-wa2', 40, 'compra wa 2', 'earn:o-wa2')`);
    db.raw.exec(`INSERT INTO orders (id, client_id, items_desc, total_cents, channel) VALUES ('o-web2', 'acc', 'Fugazza', 100000, 'web')`);
    db.raw.exec(`INSERT INTO points_ledger (id, client_id, order_id, delta, description, idempotency_key) VALUES ('p5', 'acc', 'o-web2', 25, 'compra web 2', 'earn:o-web2')`);
    assert.equal(one("SELECT total_points AS p FROM clients WHERE id = 'acc'").p, 190 + 40 + 25);
    assert.equal(one("SELECT sum(delta) AS s FROM points_ledger WHERE client_id = 'acc'").s, 255);
    assert.equal(one("SELECT count(*) AS n FROM orders WHERE client_id = 'acc'").n, 4);
  });

  it("el canje de puntos y el saldo se descuentan una sola vez; no se puede gastar dos veces", () => {
    const redeem = db.raw.prepare("INSERT INTO points_ledger (id, client_id, delta, description, idempotency_key) VALUES (?, 'acc', -150, 'canje', 'orden:o9:puntos')");
    redeem.run("r1");
    assert.equal(one("SELECT total_points AS p FROM clients WHERE id = 'acc'").p, 40);
    assert.throws(() => redeem.run("r2"), /UNIQUE/);
    // Un segundo canje distinto ya no alcanza: el saldo no queda negativo.
    assert.throws(() => db.raw.exec(`INSERT INTO points_ledger (id, client_id, delta, description, idempotency_key) VALUES ('r3', 'acc', -150, 'canje', 'orden:o10:puntos')`), /CHECK|constraint/i);
    assert.equal(one("SELECT total_points AS p FROM clients WHERE id = 'acc'").p, 40);

    const debit = db.raw.prepare("INSERT INTO credit_ledger (id, client_id, delta_cents, motivo, idempotency_key) VALUES (?, 'acc', -200000, 'compra', 'debit:o9')");
    debit.run("d1");
    assert.equal(one("SELECT credit_cents AS c FROM clients WHERE id = 'acc'").c, 100000);
    assert.throws(() => debit.run("d2"), /UNIQUE/);
    assert.equal(one("SELECT credit_cents AS c FROM clients WHERE id = 'acc'").c, 100000);
  });

  it("una conversación nueva del mismo teléfono (sin vínculo previo) cae en la cuenta verificada, no en la ficha suelta ni en la de Fudo", async () => {
    db.raw.exec("DELETE FROM wa_conversations");
    const conv = await d1InboundRepo(db).upsertConversation(PHONE, "Ana");
    assert.equal(one("SELECT client_id AS c FROM wa_conversations WHERE id = ?", conv.id).c, "acc");
  });

  it("sin cuenta verificada todo sigue como antes: la ficha suelta más antigua", async () => {
    db.raw.exec("UPDATE clients SET phone_verified_at = NULL WHERE id = 'acc'");
    db.raw.exec("DELETE FROM wa_conversations");
    const conv = await d1InboundRepo(db).upsertConversation(PHONE, "Ana");
    const c = one("SELECT client_id AS c FROM wa_conversations WHERE id = ?", conv.id).c;
    assert.ok(c === "wa1" || c === "fd1");
  });

  it("el perfil del bot usa el nombre de la cuenta y cuenta los pedidos del portal, de WhatsApp y de Fudo", async () => {
    const profile = await d1BotRepo(db).customerProfile!(PHONE);
    assert.equal(profile?.name, "Ana Pérez");
    assert.equal(profile?.orderCount, 3);
    assert.ok(profile?.topProducts.includes("Muzza"));
  });

  it("el pedido de Fudo sigue en su ficha y no se cuenta dos veces los puntos", () => {
    assert.equal(one("SELECT client_id AS c FROM orders WHERE id = 'o-fudo'").c, "fd1");
    assert.equal(one("SELECT sum(total_points) AS s FROM clients").s, 190);
  });
});
