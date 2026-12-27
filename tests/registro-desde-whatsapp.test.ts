/** Registro con el link del bot: opt-in a promociones, vínculo de la conversación y purga. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTestDb } from "./helpers/sqlite-d1.ts";
import { createAuth } from "../src/lib/data/auth.ts";
import { registerClient, purgeStaleUnverified } from "../src/lib/data/client-signup.ts";
import { completeSignupLink } from "../src/lib/data/client-link.ts";
import "./helpers/alias.ts";
import { clientSignupSchema } from "../src/lib/clients/signup-schema.ts";

const valid = { nombre: "Ana", apellido: "Pérez", telefono: "11 5555-0142", calle: "Thames", altura: "856", localidad: "CABA", email: "ana@example.test", password: "clave-segura-123", terminos: true as const };

function setup() {
  const db = createTestDb();
  const auth = createAuth({
    sendResetPassword: async () => {}, database: db.raw, secret: "x".repeat(40), baseURL: "https://opsyndely.la-gambeta.com",
    allowSignUp: true, requireEmailVerification: true, sendVerificationEmail: async () => {},
  });
  return { db, auth };
}
const addConversation = (db: ReturnType<typeof setup>["db"], phone: string, clientId: string | null = null) =>
  db.raw.prepare("INSERT INTO wa_conversations (id, client_phone, client_id) VALUES (?, ?, ?)").run(`c-${phone}`, phone, clientId);
const conversationClient = (db: ReturnType<typeof setup>["db"], phone: string) =>
  (db.raw.prepare("SELECT client_id FROM wa_conversations WHERE client_phone = ?").get(phone) as { client_id: string | null }).client_id;
const ficha = (db: ReturnType<typeof setup>["db"]) =>
  db.raw.prepare("SELECT id, wa_marketing_opt_in AS optin, wa_opt_in_at AS at FROM clients").get() as { id: string; optin: number; at: string | null };

describe("registro desde el link del bot", () => {
  it("con token válido la conversación (con o sin el 9) queda sin cuenta hasta confirmar el mail, y con la casilla acepta promociones", async () => {
    const { db, auth } = setup();
    addConversation(db, "541155550142");
    await registerClient(db, auth, clientSignupSchema.parse({ ...valid, promos: true }), { waPhone: "+5491155550142" });
    const c = ficha(db);
    assert.equal(conversationClient(db, "541155550142"), null);
    db.raw.exec(`UPDATE "user" SET emailVerified = 1`);
    await completeSignupLink(db, (db.raw.prepare(`SELECT id FROM "user"`).get() as { id: string }).id);
    assert.equal(conversationClient(db, "541155550142"), c.id);
    assert.equal(c.optin, 1);
    assert.ok(c.at);
  });

  it("sin token no vincula; sin casilla no acepta promociones", async () => {
    const { db, auth } = setup();
    addConversation(db, "5491155550142");
    await registerClient(db, auth, clientSignupSchema.parse(valid));
    const c = ficha(db);
    assert.equal(conversationClient(db, "5491155550142"), null);
    assert.equal(c.optin, 0);
    assert.equal(c.at, null);
  });

  it("no pisa una conversación que ya tiene cliente", async () => {
    const { db, auth } = setup();
    db.raw.prepare("INSERT INTO clients (id, name, phone, phone_digits) VALUES ('otro', 'Otro', '+5491100000000', '1100000000')").run();
    addConversation(db, "5491155550142", "otro");
    await registerClient(db, auth, clientSignupSchema.parse(valid), { waPhone: "+5491155550142" });
    assert.equal(conversationClient(db, "5491155550142"), "otro");
  });

  it("la purga de fichas sin confirmar deja la conversación sin cliente", async () => {
    const { db, auth } = setup();
    addConversation(db, "5491155550142");
    await registerClient(db, auth, clientSignupSchema.parse(valid), { waPhone: "+5491155550142" });
    assert.equal(conversationClient(db, "5491155550142"), null);
    db.raw.prepare(`UPDATE "user" SET createdAt = ?`).run(new Date(Date.now() - 2 * 3600_000).toISOString());
    await purgeStaleUnverified(db, "ana@example.test");
    assert.equal(conversationClient(db, "5491155550142"), null);
  });
});
