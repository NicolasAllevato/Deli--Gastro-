import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { checkOpenWAWebhook } from "../workers/whatsapp-bot/src/openwa-webhook.ts";
import { loadProvider, openwaChannel } from "../workers/whatsapp-bot/src/provider.ts";
import type { SqlDatabase } from "../src/lib/data/sql.ts";

const NOW = Date.parse("2026-12-05T15:00:00.000Z");
const SECRET = "whsec-test";
const body = (timestamp?: string) =>
  JSON.stringify({
    event: "message.received",
    ...(timestamp ? { timestamp } : {}),
    sessionId: "prueba",
    data: { id: "3EB0A1", from: "5491155550101@c.us", chatId: "5491155550101@c.us", body: "Hola", type: "text", timestamp: 1786000000, fromMe: false, kind: "individual" },
  });
const sign = (raw: string, secret = SECRET) => "sha256=" + createHmac("sha256", secret).update(raw).digest("hex");
const statusOf = (r: ReturnType<typeof checkOpenWAWebhook>) => (r.ok ? null : r.status);

describe("worker: webhook de OpenWA", () => {
  it("firma válida y fecha reciente: devuelve el mensaje común", () => {
    const raw = body("2026-12-05T15:00:30.000Z");
    const r = checkOpenWAWebhook(raw, sign(raw), SECRET, NOW);
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.events[0]?.kind, "message");
  });

  it("firma inválida o ausente: 401", () => {
    const raw = body("2026-12-05T15:00:00.000Z");
    for (const sig of [sign(raw, "otro"), "sha256=00", null]) {
      assert.equal(statusOf(checkOpenWAWebhook(raw, sig, SECRET, NOW)), 401);
    }
  });

  it("sin secreto configurado: 403", () => {
    const raw = body("2026-12-05T15:00:00.000Z");
    assert.equal(statusOf(checkOpenWAWebhook(raw, sign(raw, ""), undefined, NOW)), 403);
  });

  it("replay: bien firmado pero viejo o sin fecha: 409", () => {
    for (const raw of [body("2026-12-05T14:00:00.000Z"), body()]) {
      assert.equal(statusOf(checkOpenWAWebhook(raw, sign(raw), SECRET, NOW)), 409);
    }
  });

  it("cuerpo no JSON pero firmado: 400", () => {
    const raw = "no-json";
    assert.equal(statusOf(checkOpenWAWebhook(raw, sign(raw), SECRET, NOW)), 400);
  });
});

describe("worker: selector de proveedor y salida", () => {
  const dbWith = (value: string | null, fail = false): SqlDatabase =>
    ({
      prepare: () => ({
        bind: () => ({
          first: async () => {
            if (fail) throw new Error("d1");
            return value === null ? null : { value };
          },
        }),
      }),
    }) as unknown as SqlDatabase;

  it("por defecto y ante cualquier falla es meta; solo \"openwa\" cambia", async () => {
    assert.equal(await loadProvider(dbWith(null)), "meta");
    assert.equal(await loadProvider(dbWith('"meta"')), "meta");
    assert.equal(await loadProvider(dbWith("{roto")), "meta");
    assert.equal(await loadProvider(dbWith(null, true)), "meta");
    assert.equal(await loadProvider(dbWith('"openwa"')), "openwa");
  });

  it("sin secrets completos no hay canal OpenWA", () => {
    assert.equal(openwaChannel({ OPENWA_URL: "https://wa.x", OPENWA_API_KEY: "k" }), null);
  });

  it("envío por OpenWA con fetch simulado: chat 1 a 1, API key y devuelve el id", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ messageId: "ABC" }), { status: 200 });
    }) as unknown as typeof fetch;
    const channel = openwaChannel({ OPENWA_URL: "https://wa.x/", OPENWA_API_KEY: "k", OPENWA_SESSION_ID: "prueba" }, fake);
    assert.ok(channel);
    assert.equal(await channel.send("+54 9 11 5555-0101", "Hola"), "ABC");
    assert.equal(calls[0].url, "https://wa.x/api/sessions/prueba/messages/send-text");
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), { chatId: "5491155550101@c.us", text: "Hola" });
    assert.equal((calls[0].init.headers as Record<string, string>)["X-API-Key"], "k");
  });
});
