/** Un teléfono cargado en una cuenta web no está verificado: no vincula la conversación ni sus datos. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createDemoDb, type DemoDb } from "./helpers/demo-db.ts";

const { processWebhookEvents } = await import("../src/lib/whatsapp/inbound.ts");
const { clientIdsWithPhone, ensureClientForConversation } = await import("../src/lib/whatsapp/clients.ts");

import type { WebhookEvent } from "../src/lib/whatsapp/payload.ts";
import type { WhatsAppSettings } from "../src/lib/whatsapp/config.ts";

const settings = { phoneNumberId: null } as unknown as WhatsAppSettings;
const PHONE = "5491155559999";

const message = (wamid: string): WebhookEvent => ({
  kind: "message", wamid, from: PHONE, name: "Quien escribe", timestamp: 0, phoneNumberId: "pn",
  content: { type: "text", text: "hola" },
});

function addClient(demo: DemoDb, id: string, userId: string | null) {
  demo.store.clients.push({
    id, user_id: userId, name: `Ficha ${id}`, phone: "+54 9 11 5555-9999", address: null, tier: "Bronce", total_points: 0, credit: 0,
    wa_marketing_opt_in: true, is_anonymous: false, unsubscribed_at: null,
    created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
  } as never);
}

const conversation = (demo: DemoDb) => demo.store.wa_conversations.find((c) => c.client_phone === PHONE)!;

describe("conversación de WhatsApp y teléfono sin verificar", () => {
  it("no se vincula a una ficha con cuenta web aunque el teléfono coincida", async () => {
    const demo = createDemoDb();
    addClient(demo, "ficha-con-cuenta", "user-ajeno");
    await processWebhookEvents(demo.db, [message("w1")], settings);
    assert.equal(conversation(demo).client_id, null);
  });

  it("quien escribe sin ficha propia recibe una ficha nueva sin cuenta y puede pedir", async () => {
    const demo = createDemoDb();
    addClient(demo, "ficha-con-cuenta", "user-ajeno");
    await processWebhookEvents(demo.db, [message("w1")], settings);
    const clientId = await ensureClientForConversation(demo.db, conversation(demo) as never);
    assert.notEqual(clientId, "ficha-con-cuenta");
    const created = demo.store.clients.find((c) => c.id === clientId)!;
    assert.equal(created.user_id ?? null, null);
  });

  it("una ficha sin cuenta con ese teléfono sí se vincula", async () => {
    const demo = createDemoDb();
    addClient(demo, "ficha-con-cuenta", "user-ajeno");
    addClient(demo, "ficha-wa", null);
    await processWebhookEvents(demo.db, [message("w1")], settings);
    assert.equal(conversation(demo).client_id, "ficha-wa");
  });

  it("clientIdsWithPhone sigue viendo todas las fichas (la baja de marketing debe alcanzarlas)", async () => {
    const demo = createDemoDb();
    addClient(demo, "ficha-con-cuenta", "user-ajeno");
    addClient(demo, "ficha-wa", null);
    const ids = await clientIdsWithPhone(demo.db, PHONE);
    assert.deepEqual([...ids].sort(), ["ficha-con-cuenta", "ficha-wa"]);
  });
});
