/** Registro con el link del bot: las compras previas de ese WhatsApp pasan a la cuenta recién cuando se confirma el correo. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createTestDb } from "./helpers/sqlite-d1.ts";
import { createAuth } from "../src/lib/data/auth.ts";
import { registerClient } from "../src/lib/data/client-signup.ts";
import { clientSignupSchema } from "../src/lib/clients/signup-schema.ts";
import { completeSignupLink, createLinkCode, linkStatus, confirmLink, answerLink, pendingLinkQuestion, SIGNUP_LINK_PREFIX } from "../src/lib/data/client-link.ts";
import { actors } from "./helpers/sqlite-d1.ts";

const BASE = "https://opsyndely.la-gambeta.com";
const PHONE = "5491155550142";
const valid = { nombre: "Ana", apellido: "Pérez", telefono: "11 5555-0142", calle: "Thames", altura: "856", localidad: "CABA", email: "ana@example.test", password: "clave-segura-123", terminos: true as const };

type Db = ReturnType<typeof createTestDb>;

function setup(onEmailConfirmed?: (userId: string) => Promise<void>) {
  const db = createTestDb();
  const sent: string[] = [];
  const auth = createAuth({
    sendResetPassword: async () => {}, database: db.raw, secret: "x".repeat(40), baseURL: BASE, allowSignUp: true, requireEmailVerification: true,
    sendVerificationEmail: async (_to, url) => { sent.push(url); },
    onEmailConfirmed: onEmailConfirmed ?? (async (userId) => { await completeSignupLink(db, userId); }),
  });
  return { db, auth, sent };
}

function seedPurchases(db: Db, opts: { source?: string; fudoId?: number | null } = {}) {
  const fudo = opts.source === "fudo";
  db.raw.exec(`INSERT INTO clients (id, name, phone, phone_digits, source, fudo_customer_id) VALUES ('wa1', 'Ana WA', '+${PHONE}', '1155550142', '${opts.source ?? "app"}', ${fudo ? 7 : "NULL"})`);
  db.raw.exec(`INSERT INTO wa_conversations (id, client_phone, client_id) VALUES ('conv1', '${PHONE}', 'wa1')`);
  db.raw.exec(`INSERT INTO orders (id, client_id, items_desc, total_cents, channel) VALUES ('o-wa', 'wa1', 'Muzza', 100000, 'whatsapp')`);
  db.raw.exec(`INSERT INTO points_ledger (id, client_id, order_id, delta, description, idempotency_key) VALUES ('pl1', 'wa1', 'o-wa', 120, 'compra', 'earn:o-wa')`);
  if (fudo) {
    db.raw.exec(`INSERT INTO orders (id, client_id, items_desc, total_cents, channel) VALUES ('o-fudo', 'wa1', 'Fugazza', 100000, 'fudo')`);
  }
}

const one = <T>(db: Db, sql: string, ...p: Array<string | number>) => db.raw.prepare(sql).get(...p) as T;
const account = (db: Db) => one<{ id: string; total_points: number; phone_verified_at: string | null; name: string }>(db, "SELECT id, total_points, phone_verified_at, name FROM clients WHERE user_id IS NOT NULL");
const verify = async (auth: ReturnType<typeof setup>["auth"], url: string) => auth.handler(new Request(url, { headers: { origin: BASE } }));

async function register(s: ReturnType<typeof setup>, withToken = true) {
  await registerClient(s.db, s.auth, clientSignupSchema.parse(valid), withToken ? { waPhone: `+${PHONE}` } : {});
}

describe("unión automática al confirmar el correo", () => {
  it("antes de confirmar no se mueve nada; al confirmar pasan puntos, pedidos de WhatsApp y conversación", async () => {
    const s = setup();
    seedPurchases(s.db);
    await register(s);
    const acc = account(s.db);
    assert.equal(acc.total_points, 0);
    assert.equal(acc.phone_verified_at, null);
    assert.equal(one<{ client_id: string }>(s.db, "SELECT client_id FROM orders WHERE id = 'o-wa'").client_id, "wa1");
    assert.equal((await completeSignupLink(s.db, one<{ id: string }>(s.db, `SELECT id FROM "user"`).id)).kind, "none", "sin correo confirmado no une");
    assert.equal(account(s.db).total_points, 0);

    const res = await verify(s.auth, s.sent[0]);
    assert.ok(res.status < 400);
    const after = account(s.db);
    assert.equal(after.total_points, 120);
    assert.ok(after.phone_verified_at);
    assert.equal(one<{ client_id: string }>(s.db, "SELECT client_id FROM orders WHERE id = 'o-wa'").client_id, after.id);
    assert.equal(one<{ client_id: string }>(s.db, "SELECT client_id FROM wa_conversations WHERE id = 'conv1'").client_id, after.id);
    assert.equal(one<{ n: number }>(s.db, "SELECT COUNT(*) AS n FROM client_link_codes WHERE used_at IS NULL").n, 0);
  });

  it("sin token no deja unión pendiente ni mueve nada", async () => {
    const s = setup();
    seedPurchases(s.db);
    await register(s, false);
    assert.equal(one<{ n: number }>(s.db, "SELECT COUNT(*) AS n FROM client_link_codes").n, 0);
    await verify(s.auth, s.sent[0]);
    assert.equal(account(s.db).total_points, 0);
    assert.equal(account(s.db).phone_verified_at, null);
  });

  it("si el número ya tiene otra cuenta verificada no une y la confirmación sale bien", async () => {
    const s = setup();
    seedPurchases(s.db);
    s.db.raw.exec(`INSERT INTO "user" (id, email, role, name, createdAt, updatedAt) VALUES ('u-otra', 'otra@example.test', 'cliente', 'Otra', 'x', 'x')`);
    s.db.raw.exec(`INSERT INTO clients (id, user_id, name, phone, phone_digits, phone_verified_at, source) VALUES ('acc2', 'u-otra', 'Otra', '+${PHONE}', '1155550142', '2026-01-01T00:00:00.000Z', 'app')`);
    await register(s);
    const res = await verify(s.auth, s.sent[0]);
    assert.ok(res.status < 400);
    assert.equal(one<{ emailVerified: number }>(s.db, `SELECT emailVerified FROM "user" WHERE email = 'ana@example.test'`).emailVerified, 1);
    const mine = one<{ total_points: number; phone_verified_at: string | null }>(s.db, "SELECT total_points, phone_verified_at FROM clients WHERE name = 'Ana Pérez'");
    assert.equal(mine.total_points, 0);
    assert.equal(mine.phone_verified_at, null);
    assert.equal(one<{ total_points: number }>(s.db, "SELECT total_points FROM clients WHERE id = 'wa1'").total_points, 120);
    const row = one<{ outcome: string }>(s.db, "SELECT outcome FROM client_link_codes WHERE code_hash LIKE 'signup:%'");
    assert.equal(row.outcome, "rejected");
  });

  it("confirmar dos veces no duplica la unión", async () => {
    const s = setup();
    seedPurchases(s.db);
    await register(s);
    await verify(s.auth, s.sent[0]);
    const userId = one<{ id: string }>(s.db, `SELECT id FROM "user"`).id;
    assert.equal((await completeSignupLink(s.db, userId)).kind, "none");
    assert.equal(account(s.db).total_points, 120);
    assert.equal(one<{ n: number }>(s.db, "SELECT COUNT(*) AS n FROM points_ledger").n, 1);
  });

  it("una unión vencida (más de 24 h) no une y queda rechazada", async () => {
    const s = setup();
    seedPurchases(s.db);
    await register(s);
    s.db.raw.exec(`UPDATE client_link_codes SET expires_at = '2020-01-01T00:00:00.000Z'`);
    s.db.raw.exec(`UPDATE "user" SET emailVerified = 1`);
    const userId = one<{ id: string }>(s.db, `SELECT id FROM "user"`).id;
    assert.equal((await completeSignupLink(s.db, userId)).kind, "expired");
    assert.equal(account(s.db).total_points, 0);
    assert.equal(one<{ outcome: string }>(s.db, "SELECT outcome FROM client_link_codes").outcome, "rejected");
  });

  it("si la unión falla, la confirmación del correo sale igual", async () => {
    const s = setup(async () => { throw new Error("boom"); });
    seedPurchases(s.db);
    await register(s);
    const res = await verify(s.auth, s.sent[0]);
    assert.ok(res.status < 400);
    assert.equal(one<{ emailVerified: number }>(s.db, `SELECT emailVerified FROM "user"`).emailVerified, 1);
  });

  it("de una ficha de Fudo pasan los puntos sin editarla ni mover sus pedidos de Fudo", async () => {
    const s = setup();
    seedPurchases(s.db, { source: "fudo" });
    await register(s);
    await verify(s.auth, s.sent[0]);
    const fudo = one<{ name: string; phone: string; total_points: number; fudo_customer_id: number }>(s.db, "SELECT name, phone, total_points, fudo_customer_id FROM clients WHERE id = 'wa1'");
    assert.equal(fudo.name, "Ana WA");
    assert.equal(fudo.phone, `+${PHONE}`);
    assert.equal(fudo.fudo_customer_id, 7);
    assert.equal(fudo.total_points, 0);
    assert.equal(account(s.db).total_points, 120);
    assert.equal(one<{ client_id: string }>(s.db, "SELECT client_id FROM orders WHERE id = 'o-fudo'").client_id, "wa1");
  });

  it("la fila de unión no es un código: ni pendiente en el portal, ni confirmable, ni cuenta para el tope, ni pregunta del bot", async () => {
    const s = setup();
    seedPurchases(s.db);
    await register(s);
    const row = one<{ code_hash: string; asked_at: string | null }>(s.db, "SELECT code_hash, asked_at FROM client_link_codes");
    assert.ok(row.code_hash.startsWith(SIGNUP_LINK_PREFIX));
    assert.equal(row.asked_at, null);
    const actor = { ...actors.ana, userId: one<{ id: string }>(s.db, `SELECT id FROM "user"`).id };
    assert.equal((await linkStatus(s.db, actor)).pending, null);
    assert.equal((await confirmLink(s.db, actor)).kind, "none");
    assert.equal(account(s.db).phone_verified_at, null);
    assert.equal(await pendingLinkQuestion(s.db, "conv1"), false);
    assert.equal((await answerLink(s.db, { conversationId: "conv1", answer: "yes" })).kind, "none");
    for (let i = 0; i < 5; i++) assert.equal((await createLinkCode(s.db, actor, { secret: "s" })).ok, true);
  });
});
