/** getConversation del Worker: accountLinked es true solo con cuenta del portal y WhatsApp verificado. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createTestDb } from "./helpers/sqlite-d1.ts";

const { d1BotRepo } = await import("../workers/whatsapp-bot/src/repo/d1.ts");

const PHONE = "5491155551234";

function world(client: string | null) {
  const db = createTestDb();
  db.raw.exec(`INSERT INTO "user" (id, email, role, createdAt, updatedAt) VALUES ('u1', 'a@x.test', 'cliente', 'x', 'x')`);
  db.raw.exec(`INSERT INTO clients (id, user_id, name, phone, phone_digits, phone_verified_at) VALUES ('acc', 'u1', 'Cuenta', '+5491100000000', '1100000000', '2026-12-01T00:00:00.000Z')`);
  db.raw.exec(`INSERT INTO clients (id, name, phone, phone_digits) VALUES ('sinver', 'Sin verificar', '+5491100000001', '1100000001')`);
  db.raw.exec(`INSERT INTO "user" (id, email, role, createdAt, updatedAt) VALUES ('u2', 'b@x.test', 'cliente', 'x', 'x')`);
  db.raw.exec(`INSERT INTO clients (id, user_id, name, phone, phone_digits) VALUES ('cuentasinver', 'u2', 'Cuenta sin verificar', '+5491100000002', '1100000002')`);
  db.raw.exec(`INSERT INTO wa_conversations (id, client_phone, client_id) VALUES ('c1', '${PHONE}', ${client ? `'${client}'` : "NULL"})`);
  return d1BotRepo(db);
}

describe("accountLinked en getConversation", () => {
  it("true con cuenta verificada; false con ficha suelta o sin cliente", async () => {
    assert.equal((await world("acc").getConversation(PHONE))?.accountLinked, true);
    assert.equal((await world("sinver").getConversation(PHONE))?.accountLinked, false);
    assert.equal((await world(null).getConversation(PHONE))?.accountLinked, false);
    // Una cuenta del portal con el teléfono sin verificar tampoco cuenta como vinculada.
    assert.equal((await world("cuentasinver").getConversation(PHONE))?.accountLinked, false);
  });
});
