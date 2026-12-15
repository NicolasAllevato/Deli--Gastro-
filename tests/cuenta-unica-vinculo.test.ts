/**
 * Cuenta única sobre D1 real (node:sqlite): códigos (hash, vencimiento, reuso, tope), pregunta del bot, phishing (NO no une nada) y
 * unión de fichas (puntos, saldo con vencimientos, pedidos, Fudo intacto, doble ejecución, teléfono ya verificado, BAJA, pagos pendientes).
 */
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createTestDb, actors } from "./helpers/sqlite-d1.ts";
import { executeD1Plan, type Plan } from "../src/lib/data/plan-sql.ts";

const link = await import("../src/lib/data/client-link.ts");
const { LINK_ANSWER_WINDOW_MS, LINK_CODE_TTL_MS, hashLinkCode } = await import("../src/lib/clients/link-code.ts");
const { createFakeClient } = await import("../src/lib/demo/fake-client.ts");
const { reservedCredit } = await import("../src/lib/credit-server.ts");

const SECRET = "secreto-de-prueba";
const T0 = new Date("2026-12-14T15:00:00.000Z");
const at = (ms: number) => () => new Date(T0.getTime() + ms);
const opts = (ms = 0) => ({ secret: SECRET, now: at(ms) });
const PHONE = "5491155551234";
const TAIL = "1155551234";
const user = actors.ana;

let db: ReturnType<typeof createTestDb>;
type Row = Record<string, unknown>;
const one = (sql: string, ...p: Array<string | number | null>): Row => ({ ...(db.raw.prepare(sql).get(...p) as Row) });
const all = (sql: string, ...p: Array<string | number | null>): Row[] => (db.raw.prepare(sql).all(...p) as Row[]).map((r) => ({ ...r }));

function seed() {
  db.raw.exec(`INSERT INTO "user" (id, email, role, name, createdAt, updatedAt) VALUES ('u-ana', 'ana.perez@correo.com', 'cliente', 'Ana Pérez', 'x', 'x')`);
  db.raw.exec(`INSERT INTO "user" (id, email, role, name, createdAt, updatedAt) VALUES ('u-otra', 'otra@correo.com', 'cliente', 'Otra', 'x', 'x')`);
  // Cuenta de Ana (teléfono escrito al registrarse, sin verificar) y la de otra persona.
  db.raw.exec(`INSERT INTO clients (id, user_id, name, phone, phone_digits, total_points, source) VALUES ('acc', 'u-ana', 'Ana Pérez', '+5491100000000', '1100000000', 40, 'app')`);
  db.raw.exec(`INSERT INTO clients (id, user_id, name, phone, phone_digits, source) VALUES ('acc2', 'u-otra', 'Otra', '+5491122222222', '1122222222', 'app')`);
  // Ficha de WhatsApp sin cuenta (con puntos, saldo y pedidos) y ficha de Fudo con el mismo teléfono.
  db.raw.exec(`INSERT INTO clients (id, name, phone, phone_digits, source, wa_marketing_opt_in) VALUES ('wa1', 'Ana WA', '${PHONE}', '${TAIL}', 'app', 1)`);
  db.raw.exec(`INSERT INTO clients (id, name, phone, phone_digits, address, source, fudo_customer_id) VALUES ('fd1', 'Ana Fudo', '${PHONE}', '${TAIL}', 'Calle 1', 'fudo', 9)`);
  db.raw.exec(`INSERT INTO wa_conversations (id, client_phone, client_id) VALUES ('conv1', '${PHONE}', 'wa1')`);
  db.raw.exec(`INSERT INTO orders (id, client_id, items_desc, total_cents, channel) VALUES ('o-wa', 'wa1', 'Muzza', 100000, 'whatsapp')`);
  db.raw.exec(`INSERT INTO orders (id, client_id, items_desc, total_cents, channel) VALUES ('o-fudo', 'fd1', 'Fugazza', 100000, 'fudo')`);
  db.raw.exec(`INSERT INTO reviews (id, order_id, client_id, rating) VALUES ('rv-wa', 'o-wa', 'wa1', 5)`);
  db.raw.exec(`INSERT INTO reviews (id, order_id, client_id, rating) VALUES ('rv-fudo', 'o-fudo', 'fd1', 4)`);
  db.raw.exec(`INSERT INTO points_ledger (id, client_id, order_id, delta, description, idempotency_key) VALUES ('pl-wa', 'wa1', 'o-wa', 120, 'compra', 'earn:o-wa')`);
  db.raw.exec(`INSERT INTO points_ledger (id, client_id, order_id, delta, description, idempotency_key) VALUES ('pl-fd', 'fd1', 'o-fudo', 50, 'fudo', 'earn:o-fudo')`);
  db.raw.exec(`INSERT INTO credit_ledger (id, client_id, delta_cents, motivo, idempotency_key, expires_at) VALUES ('cl-wa', 'wa1', 500000, 'reclamo', 'k-credit', '2027-03-01T00:00:00.000Z')`);
  db.raw.exec(`INSERT INTO reclamos (id, numero, conversation_id, client_phone, client_id, motivo) VALUES ('rec1', 1, 'conv1', '${PHONE}', 'wa1', 'frío')`);
}

beforeEach(() => {
  db = createTestDb();
  seed();
});

async function code(ms = 0): Promise<string> {
  const r = await link.createLinkCode(db, user, opts(ms));
  assert.ok(r.ok);
  return r.code;
}
/** El bot dijo la pregunta (queda guardada como mensaje saliente después de que la app la devolvió). */
function botAsked(conv: string, ms: number): void {
  db.raw.exec(`INSERT INTO wa_messages (id, conversation_id, direction, type, body, created_at) VALUES ('q-${Math.random()}', '${conv}', 'out', 'text', 'Para seguir, respondé VINCULAR.', '${new Date(T0.getTime() + ms).toISOString()}')`);
}
/** Código → pregunta → VINCULAR por WhatsApp → confirmación del portal. */
async function linked(ms = 1000): Promise<void> {
  const c = await code();
  assert.equal((await link.askLink(db, { conversationId: "conv1", code: c }, opts(ms))).kind, "asked");
  botAsked("conv1", ms + 100);
  assert.equal((await link.answerLink(db, { conversationId: "conv1", answer: "yes" }, opts(ms + 1000))).kind, "confirmed");
  assert.equal((await link.confirmLink(db, user, opts(ms + 2000))).kind, "linked");
}

describe("código de vinculación", () => {
  it("guarda solo el hash (nunca el código), vence a los 15 minutos e invalida el anterior", async () => {
    const first = await code();
    const second = await code(1000);
    const rows = all("SELECT code_hash, used_at, expires_at FROM client_link_codes ORDER BY created_at");
    assert.equal(rows.length, 2);
    assert.ok(rows.every((r) => !String(r.code_hash).includes(first) && !String(r.code_hash).includes(second)));
    assert.equal(rows[0].code_hash, await hashLinkCode(first, SECRET));
    assert.notEqual(rows[0].used_at, null);
    assert.equal(rows[1].used_at, null);
    assert.equal(rows[1].expires_at, new Date(T0.getTime() + 1000 + LINK_CODE_TTL_MS).toISOString());
    assert.equal((await link.askLink(db, { conversationId: "conv1", code: first }, opts(2000))).kind, "invalid");
    assert.equal((await link.askLink(db, { conversationId: "conv1", code: second }, opts(2000))).kind, "asked");
  });

  it("un código vencido no sirve y responde igual que uno inexistente", async () => {
    const c = await code();
    const late = await link.askLink(db, { conversationId: "conv1", code: c }, opts(LINK_CODE_TTL_MS + 1));
    const nope = await link.askLink(db, { conversationId: "conv1", code: "ZZZZZZZZ" }, opts(10));
    assert.equal(late.kind, "invalid");
    assert.deepEqual(late, nope);
  });

  it("tope de códigos por hora en la cuenta", async () => {
    for (let i = 0; i < 5; i++) await code(i);
    const r = await link.createLinkCode(db, user, opts(10));
    assert.deepEqual(r, { ok: false, reason: "rate" });
  });

  it("tope de intentos fallidos por conversación", async () => {
    for (let i = 0; i < 5; i++) assert.equal((await link.askLink(db, { conversationId: "conv1", code: "AAAAAAAA" }, opts(i))).kind, "invalid");
    const c = await code();
    assert.equal((await link.askLink(db, { conversationId: "conv1", code: c }, opts(100))).kind, "locked");
  });

  it("un código preguntado en una conversación no se puede usar desde otra", async () => {
    db.raw.exec(`INSERT INTO wa_conversations (id, client_phone) VALUES ('conv2', '5491166667777')`);
    const c = await code();
    assert.equal((await link.askLink(db, { conversationId: "conv1", code: c }, opts(10))).kind, "asked");
    assert.equal((await link.askLink(db, { conversationId: "conv2", code: c }, opts(20))).kind, "invalid");
  });

  it("repetir el mismo mensaje (reintento de la cola) devuelve la misma pregunta", async () => {
    const c = await code();
    const a = await link.askLink(db, { conversationId: "conv1", code: c }, opts(10));
    const b = await link.askLink(db, { conversationId: "conv1", code: c }, opts(20));
    assert.deepEqual(a, b);
    assert.match(a.reply, /cuenta de Ana P\. \(a•••@correo\.com\)/);
    assert.match(a.reply, /respondé VINCULAR/);
  });

  it("estado: número de cliente y vinculado o no", async () => {
    assert.deepEqual(await link.linkStatus(db, user, opts()), { available: true, clientNumber: 1, linked: false, phone: null, pending: null });
    await linked();
    const s = await link.linkStatus(db, user);
    assert.equal(s.linked, true);
  });
});

describe("phishing", () => {
  it("responder NO no une nada y gasta el código", async () => {
    const c = await code();
    await link.askLink(db, { conversationId: "conv1", code: c }, opts(10));
    botAsked("conv1", 15);
    const r = await link.answerLink(db, { conversationId: "conv1", answer: "no" }, opts(20));
    assert.equal(r.kind, "rejected");
    assert.equal(one("SELECT total_points AS p FROM clients WHERE id = 'wa1'").p, 120);
    assert.equal(one("SELECT phone_verified_at AS v FROM clients WHERE id = 'acc'").v, null);
    assert.equal(one("SELECT client_id AS c FROM wa_conversations WHERE id = 'conv1'").c, "wa1");
    assert.equal((await link.askLink(db, { conversationId: "conv1", code: c }, opts(30))).kind, "invalid");
  });

  it("un VINCULAR sin pregunta pendiente no hace nada", async () => {
    assert.deepEqual(await link.answerLink(db, { conversationId: "conv1", answer: "yes" }, opts(10)), { kind: "none" });
    assert.equal(one("SELECT phone_verified_at AS v FROM clients WHERE id = 'acc'").v, null);
  });

  it("un SÍ pasados los 10 minutos de la pregunta no une", async () => {
    const c = await code();
    await link.askLink(db, { conversationId: "conv1", code: c }, opts(10));
    const r = await link.answerLink(db, { conversationId: "conv1", answer: "yes" }, opts(10 + LINK_ANSWER_WINDOW_MS + 1));
    assert.equal(r.kind, "expired");
    assert.equal(one("SELECT phone_verified_at AS v FROM clients WHERE id = 'acc'").v, null);
  });

  it("si el bot dijo otra cosa después de la pregunta, el SÍ ya no es de la vinculación", async () => {
    const c = await code();
    await link.askLink(db, { conversationId: "conv1", code: c }, opts(10));
    db.raw.exec(`INSERT INTO wa_messages (id, conversation_id, direction, type, body, created_at) VALUES ('m1', 'conv1', 'out', 'text', 'respondé VINCULAR', '${new Date(T0.getTime() + 20).toISOString()}')`);
    assert.equal(await link.pendingLinkQuestion(db, "conv1", at(30)()), true);
    db.raw.exec(`INSERT INTO wa_messages (id, conversation_id, direction, type, body, created_at) VALUES ('m2', 'conv1', 'out', 'text', 'tu pedido: ¿confirmás?', '${new Date(T0.getTime() + 40).toISOString()}')`);
    assert.equal(await link.pendingLinkQuestion(db, "conv1", at(50)()), false);
    assert.deepEqual(await link.answerLink(db, { conversationId: "conv1", answer: "yes" }, opts(60)), { kind: "none" });
    assert.equal(one("SELECT phone_verified_at AS v FROM clients WHERE id = 'acc'").v, null);
  });
});

describe("unión de fichas", () => {
  it("mueve puntos, saldo con vencimiento, pedidos de WhatsApp, reseñas, reclamos y conversaciones; recalcula el nivel", async () => {
    await linked();
    const acc = one("SELECT total_points, credit_cents, tier, phone, phone_digits, phone_verified_at FROM clients WHERE id = 'acc'");
    assert.equal(acc.total_points, 40 + 120 + 50);
    assert.equal(acc.credit_cents, 500000);
    assert.equal(acc.tier, "Plata");
    assert.equal(acc.phone, `+549${TAIL}`);
    assert.equal(acc.phone_digits, TAIL);
    assert.notEqual(acc.phone_verified_at, null);
    assert.deepEqual(one("SELECT total_points, credit_cents FROM clients WHERE id = 'wa1'"), { total_points: 0, credit_cents: 0 });
    assert.deepEqual(one("SELECT total_points, credit_cents FROM clients WHERE id = 'fd1'"), { total_points: 0, credit_cents: 0 });
    // Asientos: mismo id, misma clave y mismo vencimiento; solo cambia la ficha.
    assert.deepEqual(one("SELECT client_id, idempotency_key FROM points_ledger WHERE id = 'pl-wa'"), { client_id: "acc", idempotency_key: "earn:o-wa" });
    assert.deepEqual(one("SELECT client_id, idempotency_key, expires_at FROM credit_ledger WHERE id = 'cl-wa'"), { client_id: "acc", idempotency_key: "k-credit", expires_at: "2027-03-01T00:00:00.000Z" });
    assert.equal(one("SELECT client_id AS c FROM orders WHERE id = 'o-wa'").c, "acc");
    assert.equal(one("SELECT client_id AS c FROM reviews WHERE id = 'rv-wa'").c, "acc");
    assert.equal(one("SELECT client_id AS c FROM reclamos WHERE id = 'rec1'").c, "acc");
    assert.equal(one("SELECT client_id AS c FROM wa_conversations WHERE id = 'conv1'").c, "acc");
    // El saldo de la cuenta coincide con la suma de sus asientos.
    assert.equal(one("SELECT sum(delta_cents) AS s FROM credit_ledger WHERE client_id = 'acc'").s, 500000);
  });

  it("deja intacta la ficha de Fudo: datos, pedido de Fudo y su reseña; solo salen puntos", async () => {
    await linked();
    assert.deepEqual(one("SELECT name, phone, phone_digits, address, source, fudo_customer_id, user_id, phone_verified_at FROM clients WHERE id = 'fd1'"), {
      name: "Ana Fudo", phone: PHONE, phone_digits: TAIL, address: "Calle 1", source: "fudo", fudo_customer_id: 9, user_id: null, phone_verified_at: null,
    });
    assert.equal(one("SELECT client_id AS c FROM orders WHERE id = 'o-fudo'").c, "fd1");
    assert.equal(one("SELECT client_id AS c FROM reviews WHERE id = 'rv-fudo'").c, "fd1");
    assert.equal(one("SELECT count(*) AS n FROM clients").n, 4);
  });

  it("la ficha de WhatsApp no se borra ni se edita (queda vacía)", async () => {
    await linked();
    assert.deepEqual(one("SELECT name, phone, phone_digits, user_id FROM clients WHERE id = 'wa1'"), { name: "Ana WA", phone: PHONE, phone_digits: TAIL, user_id: null });
  });

  it("doble ejecución: reintento y SÍ repetido no suman dos veces", async () => {
    await linked();
    const again = await link.answerLink(db, { conversationId: "conv1", answer: "yes" }, opts(3000));
    assert.equal(again.kind, "linked");
    assert.equal((again as { replayed?: boolean }).replayed, true);
    assert.equal(one("SELECT total_points AS p FROM clients WHERE id = 'acc'").p, 210);
    assert.equal(one("SELECT count(*) AS n FROM audit_log WHERE action = 'cliente.vinculo_whatsapp'").n, 1);
  });

  it("dos SÍ a la vez: el segundo aborta sin duplicar", async () => {
    const c = await code();
    await link.askLink(db, { conversationId: "conv1", code: c }, opts(10));
    botAsked("conv1", 15);
    assert.equal((await link.answerLink(db, { conversationId: "conv1", answer: "yes" }, opts(20))).kind, "confirmed");
    const [a, b] = await Promise.all([link.confirmLink(db, user, opts(30)), link.confirmLink(db, user, opts(30))]);
    assert.equal(a.kind, "linked");
    assert.ok(b.kind === "linked" || b.kind === "none");
    assert.equal(one("SELECT total_points AS p FROM clients WHERE id = 'acc'").p, 210);
  });

  it("teléfono ya verificado en otra cuenta: se rechaza y no se mueve nada", async () => {
    db.raw.exec(`UPDATE clients SET phone_digits = '${TAIL}', phone_verified_at = '2026-12-01T00:00:00.000Z' WHERE id = 'acc2'`);
    const c = await code();
    const asked = await link.askLink(db, { conversationId: "conv1", code: c }, opts(10));
    assert.equal(asked.kind, "phone_taken");
    assert.match(asked.reply, /otra cuenta/);
    assert.equal(one("SELECT total_points AS p FROM clients WHERE id = 'wa1'").p, 120);
  });

  it("si ya hay una cuenta verificada y se intenta unir otra al responder, también se rechaza", async () => {
    const c = await code();
    await link.askLink(db, { conversationId: "conv1", code: c }, opts(10));
    botAsked("conv1", 15);
    db.raw.exec(`UPDATE clients SET phone_digits = '${TAIL}', phone_verified_at = '2026-12-01T00:00:00.000Z' WHERE id = 'acc2'`);
    const r = await link.answerLink(db, { conversationId: "conv1", answer: "yes" }, opts(20));
    assert.equal(r.kind, "phone_taken");
    assert.equal(one("SELECT total_points AS p FROM clients WHERE id = 'wa1'").p, 120);
  });

  it("BAJA: si una ficha pidió la baja, la cuenta queda de baja de promociones", async () => {
    db.raw.exec(`UPDATE clients SET unsubscribed_at = '2026-11-01T00:00:00.000Z', wa_marketing_opt_in = 0 WHERE id = 'fd1'`);
    db.raw.exec(`UPDATE clients SET wa_marketing_opt_in = 1 WHERE id = 'acc'`);
    await linked();
    assert.deepEqual(one("SELECT unsubscribed_at, wa_marketing_opt_in FROM clients WHERE id = 'acc'"), { unsubscribed_at: "2026-11-01T00:00:00.000Z", wa_marketing_opt_in: 0 });
  });

  it("sin baja, la cuenta no cambia su consentimiento", async () => {
    await linked();
    assert.deepEqual(one("SELECT unsubscribed_at, wa_marketing_opt_in FROM clients WHERE id = 'acc'"), { unsubscribed_at: null, wa_marketing_opt_in: 0 });
  });

  it("vínculo viejo: la conversación apunta a una ficha con OTRA cuenta; no se mueve nada de esa ficha", async () => {
    db.raw.exec(`UPDATE wa_conversations SET client_id = 'acc2' WHERE id = 'conv1'`);
    db.raw.exec(`UPDATE clients SET total_points = 77 WHERE id = 'acc2'`);
    db.raw.exec(`INSERT INTO points_ledger (id, client_id, delta, description) VALUES ('pl-otra', 'acc2', 77, 'x')`);
    db.raw.exec(`UPDATE clients SET total_points = 77 WHERE id = 'acc2'`);
    await linked();
    assert.equal(one("SELECT total_points AS p FROM clients WHERE id = 'acc2'").p, 77);
    assert.equal(one("SELECT client_id AS c FROM points_ledger WHERE id = 'pl-otra'").c, "acc2");
    assert.equal(one("SELECT client_id AS c FROM wa_conversations WHERE id = 'conv1'").c, "acc");
    // Las fichas sin cuenta de ese teléfono sí se unieron.
    assert.equal(one("SELECT total_points AS p FROM clients WHERE id = 'acc'").p, 40 + 120 + 50 + 0);
  });

  it("pago pendiente de la ficha de origen: el clientId del snapshot, el débito y las devoluciones terminan en la cuenta", async () => {
    const snapshot = JSON.stringify({ clientId: "wa1", creditApplied: 2000, total: 5000 });
    db.raw.prepare("INSERT INTO payment_intents (id, client_id, channel, total_cents, snapshot, expires_at) VALUES ('pi1', 'wa1', 'whatsapp', 500000, ?, '2099-01-01T00:00:00.000Z')").run(snapshot);
    db.raw.exec(`INSERT INTO credit_ledger (id, client_id, delta_cents, motivo, idempotency_key) VALUES ('cl-debit', 'wa1', -200000, 'compra', 'debit:pi1')`);
    await linked();
    const pi = one("SELECT client_id, snapshot FROM payment_intents WHERE id = 'pi1'");
    assert.equal(pi.client_id, "acc");
    assert.equal(JSON.parse(String(pi.snapshot)).clientId, "acc");
    assert.equal(JSON.parse(String(pi.snapshot)).creditApplied, 2000);
    assert.equal(one("SELECT client_id AS c FROM credit_ledger WHERE id = 'cl-debit'").c, "acc");
    assert.equal(one("SELECT credit_cents AS c FROM clients WHERE id = 'acc'").c, 300000);

    const fake = createFakeClient({
      execute: async (plan) => executeD1Plan(db, actors.system, plan as unknown as Plan),
      getUser: async () => null,
      signIn: async () => ({ error: { message: "no" } }),
      signOut: async () => {},
    });
    assert.equal(await reservedCredit(fake, "acc"), 2000);
    assert.equal(await reservedCredit(fake, "wa1"), 0);
  });

  it("el SÍ no se confunde: tras unir, la marca de verificación vale para buscar por teléfono", async () => {
    await linked();
    const verified = one("SELECT id FROM clients WHERE phone_digits = ? AND phone_verified_at IS NOT NULL", TAIL);
    assert.equal(verified.id, "acc");
  });
});
