/** Vista previa de campañas: cuántos aceptaron promociones pero no tienen WhatsApp vinculado. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createTestDb, actors } from "./helpers/sqlite-d1.ts";
import { executeD1Plan, type Plan } from "../src/lib/data/plan-sql.ts";

const { createFakeClient } = await import("../src/lib/demo/fake-client.ts");
const campaigns = await import("../src/lib/whatsapp/campaigns.ts");

function world() {
  const sqlite = createTestDb();
  const db = createFakeClient({
    execute: async (plan) => executeD1Plan(sqlite, actors.system, plan as unknown as Plan),
    getUser: async () => null,
    signIn: async () => ({ error: { message: "no" } }),
    signOut: async () => {},
  });
  return { sqlite, db };
}
const client = (s: ReturnType<typeof world>["sqlite"], id: string, optIn: number, unsub: string | null = null) =>
  s.raw.prepare("INSERT INTO clients (id, name, phone, phone_digits, wa_marketing_opt_in, unsubscribed_at) VALUES (?, ?, ?, ?, ?, ?)").run(id, id, `+54911${id}`, id, optIn, unsub);

describe("countOptedInWithoutWhatsapp", () => {
  it("cuenta solo a quienes aceptaron, no se dieron de baja y no tienen conversación vinculada", async () => {
    const { sqlite, db } = world();
    client(sqlite, "1000001", 1);
    client(sqlite, "1000002", 1);
    client(sqlite, "1000003", 1, "2026-12-01T00:00:00Z");
    client(sqlite, "1000004", 0);
    client(sqlite, "1000005", 1);
    sqlite.raw.prepare("INSERT INTO wa_conversations (id, client_phone, client_id) VALUES ('w', '5491110000005', '1000005')").run();
    assert.equal(await campaigns.countOptedInWithoutWhatsapp(db as never), 2);
    assert.equal((await campaigns.resolveRecipients(db as never, { kind: "all" })).length, 1);
  });
});
