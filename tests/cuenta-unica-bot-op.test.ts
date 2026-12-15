/** Operación interna firmada `link` del bot: cuerpo estricto (el teléfono nunca viaja), takeover, dependencia ausente y reenvío a la app. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createDemoDb, type DemoDb } from "./helpers/demo-db.ts";

const { handleBot } = await import("../src/lib/bot-internal/handlers.ts");
const { signBotRequest } = await import("../src/lib/bot-internal/signature.ts");
import type { BotDeps } from "../src/lib/bot-internal/handlers.ts";

const T0 = new Date("2026-10-20T15:00:00.000Z");
const SECRET = "secreto-de-prueba-de-al-menos-32-caracteres";
const CONV = "11111111-1111-4111-8111-111111111111";
const iso = (s: number) => new Date(T0.getTime() + s * 1000).toISOString();

function newDemo(takeover = false): DemoDb {
  return createDemoDb((s) => {
    s.wa_conversations.push({
      id: CONV, client_phone: "5491155550101", contact_name: "Sofía", client_id: null, state: {},
      human_takeover: takeover, last_inbound_at: null, updated_at: T0.toISOString(), created_at: T0.toISOString(),
    });
    s.wa_messages.push({ id: crypto.randomUUID(), conversation_id: CONV, wamid: "w1", direction: "in", type: "text", body: "x", status: null, tokens: null, created_at: iso(-30) });
  });
}

const calls: string[] = [];
const linkAccount: NonNullable<BotDeps["linkAccount"]> = {
  ask: async (c, code) => { calls.push(`ask:${c}:${code}`); return { kind: "asked", reply: "¿Es tu cuenta?" }; },
  answer: async (c, a) => { calls.push(`answer:${c}:${a}`); return { kind: "confirmed", reply: "Listo" }; },
  unlink: async (c) => { calls.push(`unlink:${c}`); return { kind: "unlinked", reply: "Desvinculado" }; },
};

async function call(demo: DemoDb, body: Record<string, unknown>, deps: Partial<BotDeps> = { linkAccount }) {
  const path = "/api/internal/bot/link";
  const rawBody = JSON.stringify(body);
  const timestamp = String(Math.floor(T0.getTime() / 1000));
  const nonce = crypto.randomUUID();
  const headers = new Map([["x-bot-timestamp", timestamp], ["x-bot-nonce", nonce], ["x-bot-signature", signBotRequest(SECRET, { timestamp, nonce, method: "POST", path, body: rawBody })]]);
  return handleBot("link", { method: "POST", path, headers: { get: (n) => headers.get(n.toLowerCase()) ?? null }, rawBody, ip: "1.2.3.4" },
    { db: demo.db, secrets: { current: SECRET, previous: "" }, now: () => T0, rateLimit: async () => true, log: () => undefined, ...deps });
}

describe("operación interna link", () => {
  it("el paso code pasa a la app el código y la conversación, y devuelve el texto a decir", async () => {
    calls.length = 0;
    const r = await call(newDemo(), { conversationId: CONV, inboundWamid: "w1", step: "code", code: "ABCD2345" });
    assert.equal(r.status, 200);
    assert.deepEqual({ kind: r.body.kind, reply: r.body.reply }, { kind: "asked", reply: "¿Es tu cuenta?" });
    assert.deepEqual(calls, [`ask:${CONV}:ABCD2345`]);
  });

  it("el paso answer reenvía SÍ/NO", async () => {
    calls.length = 0;
    const r = await call(newDemo(), { conversationId: CONV, inboundWamid: "w1", step: "answer", answer: "yes" });
    assert.equal(r.status, 200);
    assert.deepEqual(calls, [`answer:${CONV}:yes`]);
  });

  it("el paso unlink desvincula la cuenta de esa conversación", async () => {
    calls.length = 0;
    const r = await call(newDemo(), { conversationId: CONV, inboundWamid: "w1", step: "unlink" });
    assert.equal(r.status, 200);
    assert.deepEqual(calls, [`unlink:${CONV}`]);
  });

  it("con el proveedor no oficial (OpenWA) no se vincula ni se desvincula", async () => {
    calls.length = 0;
    const demo = createDemoDb((st) => {
      st.wa_conversations.push({ id: CONV, client_phone: "5491155550101", contact_name: "Sofía", client_id: null, state: {}, human_takeover: false, last_inbound_at: null, updated_at: T0.toISOString(), created_at: T0.toISOString() });
      st.wa_messages.push({ id: crypto.randomUUID(), conversation_id: CONV, wamid: "w1", direction: "in", type: "text", body: "x", status: null, tokens: null, created_at: iso(-30) });
      st.global_config.push({ key: "whatsapp_proveedor", value: "openwa" });
    });
    const r = await call(demo, { conversationId: CONV, inboundWamid: "w1", step: "code", code: "ABCD2345" });
    assert.equal(r.status, 409);
    assert.deepEqual(calls, []);
  });

  it("sin el secreto de firma la app responde 503 y no inventa una respuesta", async () => {
    const failing: NonNullable<BotDeps["linkAccount"]> = { ...linkAccount, ask: async () => { throw Object.assign(new Error("falta"), { name: "LinkSecretError" }); } };
    const r = await call(newDemo(), { conversationId: CONV, inboundWamid: "w1", step: "code", code: "ABCD2345" }, { linkAccount: failing });
    assert.equal(r.status, 503);
  });

  it("un teléfono o un campo de más en el cuerpo es un 400: nunca se acepta el teléfono del cuerpo", async () => {
    calls.length = 0;
    const r = await call(newDemo(), { conversationId: CONV, inboundWamid: "w1", step: "code", code: "ABCD2345", phone: "5491100000000" });
    assert.equal(r.status, 400);
    assert.deepEqual(calls, []);
  });

  it("con una persona a cargo no se procesa", async () => {
    calls.length = 0;
    const r = await call(newDemo(true), { conversationId: CONV, inboundWamid: "w1", step: "code", code: "ABCD2345" });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, "human_takeover");
    assert.deepEqual(calls, []);
  });

  it("sin la dependencia (demo) responde 503; sin firma, 401", async () => {
    const r = await call(newDemo(), { conversationId: CONV, inboundWamid: "w1", step: "code", code: "ABCD2345" }, {});
    assert.equal(r.status, 503);
    const bad = await handleBot("link", { method: "POST", path: "/api/internal/bot/link", headers: { get: () => null }, rawBody: "{}", ip: "1.2.3.4" },
      { db: newDemo().db, secrets: { current: SECRET, previous: "" }, now: () => T0, rateLimit: async () => true, log: () => undefined, linkAccount });
    assert.equal(bad.status, 401);
  });

  it("un mensaje entrante ajeno a la conversación se rechaza", async () => {
    const r = await call(newDemo(), { conversationId: CONV, inboundWamid: "otro", step: "code", code: "ABCD2345" });
    assert.equal(r.status, 403);
  });
});
