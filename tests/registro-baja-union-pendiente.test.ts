/** Baja de la cuenta con la unión del registro todavía pendiente: el código se anula y no une nada después. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createTestDb } from "./helpers/sqlite-d1.ts";
import { createAuth } from "../src/lib/data/auth.ts";
import { registerClient } from "../src/lib/data/client-signup.ts";
import { clientSignupSchema } from "../src/lib/clients/signup-schema.ts";
import { completeSignupLink } from "../src/lib/data/client-link.ts";

const BASE = "https://opsyndely.la-gambeta.com";
const PHONE = "5491155550142";
const valid = { nombre: "Ana", apellido: "Pérez", telefono: "11 5555-0142", calle: "Thames", altura: "856", localidad: "CABA", email: "ana@example.test", password: "clave-segura-123", terminos: true as const };

type Db = ReturnType<typeof createTestDb>;

async function registerWithPurchases(joinOnConfirm: boolean) {
  const db = createTestDb();
  const sent: string[] = [];
  const auth = createAuth({
    sendResetPassword: async () => {}, database: db.raw, secret: "x".repeat(40), baseURL: BASE, allowSignUp: true, requireEmailVerification: true,
    sendVerificationEmail: async (_to, url) => { sent.push(url); },
    onEmailConfirmed: async (userId) => { if (joinOnConfirm) await completeSignupLink(db, userId); },
  });
  db.raw.exec(`INSERT INTO clients (id, name, phone, phone_digits, source) VALUES ('wa1', 'Ana WA', '+${PHONE}', '1155550142', 'app')`);
  db.raw.exec(`INSERT INTO wa_conversations (id, client_phone, client_id) VALUES ('conv1', '${PHONE}', 'wa1')`);
  db.raw.exec(`INSERT INTO points_ledger (id, client_id, delta, description, idempotency_key) VALUES ('pl1', 'wa1', 120, 'compra', 'earn:x')`);
  await registerClient(db, auth, clientSignupSchema.parse(valid), { waPhone: `+${PHONE}` });
  const userId = one<{ id: string }>(db, `SELECT id FROM "user"`).id;
  const confirm = () => auth.handler(new Request(sent[0]!, { headers: { origin: BASE } }));
  return { db, userId, confirm };
}

const one = <T>(db: Db, sql: string): T => db.raw.prepare(sql).get() as T;
const code = (db: Db) => one<{ used_at: string | null; outcome: string | null }>(db, "SELECT used_at, outcome FROM client_link_codes WHERE code_hash LIKE 'signup:%'");
const conversationClient = (db: Db) => one<{ client_id: string | null }>(db, "SELECT client_id FROM wa_conversations WHERE id = 'conv1'").client_id;
const remove = (db: Db, userId: string) => db.raw.prepare(`DELETE FROM "user" WHERE id = ?`).run(userId);

async function assertNothingJoins(db: Db, userId: string) {
  assert.ok(code(db).used_at);
  assert.equal(code(db).outcome, "rejected");
  assert.equal((await completeSignupLink(db, userId)).kind, "none");
  assert.equal(one<{ client_id: string }>(db, "SELECT client_id FROM points_ledger WHERE id = 'pl1'").client_id, "wa1");
  assert.equal(conversationClient(db), "wa1", "sigue en la ficha de WhatsApp, no en la cuenta dada de baja");
}

describe("baja con el alta pendiente de unión", () => {
  it("antes de confirmar el correo", async () => {
    const s = await registerWithPurchases(true);
    assert.equal(code(s.db).used_at, null);
    remove(s.db, s.userId);
    await s.confirm();
    await assertNothingJoins(s.db, s.userId);
  });

  it("con el correo confirmado y la unión sin hacer", async () => {
    const s = await registerWithPurchases(false);
    await s.confirm();
    assert.equal(code(s.db).used_at, null);
    remove(s.db, s.userId);
    await assertNothingJoins(s.db, s.userId);
  });

  it("después de unir: la conversación queda libre", async () => {
    const s = await registerWithPurchases(true);
    await s.confirm();
    assert.notEqual(conversationClient(s.db), "wa1");
    remove(s.db, s.userId);
    assert.equal(conversationClient(s.db), null);
    assert.equal((await completeSignupLink(s.db, s.userId)).kind, "none");
  });
});
