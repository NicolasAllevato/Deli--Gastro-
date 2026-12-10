import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { handleWebChat, isWebChatRequest, WEB_CHAT_PATH, type WebChatRouteDeps } from "../workers/whatsapp-bot/src/web-chat-route.ts";
import { webChatTurn, WEB_HANDOFF_REPLY } from "../workers/whatsapp-bot/src/bot/web-chat.ts";
import { askWebAgent, type WhatsappBotBinding } from "../src/lib/chat/web-agent.ts";
import { BOT_NONCE_HEADER, BOT_SIGNATURE_HEADER, BOT_TIMESTAMP_HEADER, deriveWebChatKey, signBotRequest } from "../src/lib/bot-internal/signature.ts";
import type { BotRepo } from "../workers/whatsapp-bot/src/repo/types.ts";

const SECRET = "s".repeat(40);
const NOW = 1_800_000_000_000;

function signed(body: string, over: { secret?: string; nonce?: string; ts?: number; path?: string } = {}): Request {
  const timestamp = String(Math.floor((over.ts ?? NOW) / 1000));
  const nonce = over.nonce ?? crypto.randomUUID();
  const path = over.path ?? WEB_CHAT_PATH;
  const signature = signBotRequest(deriveWebChatKey(over.secret ?? SECRET), { timestamp, nonce, method: "POST", path, body });
  return new Request(`https://whatsapp-bot${path}`, {
    method: "POST",
    headers: { [BOT_TIMESTAMP_HEADER]: timestamp, [BOT_NONCE_HEADER]: nonce, [BOT_SIGNATURE_HEADER]: signature },
    body,
  });
}

function routeDeps(over: Partial<WebChatRouteDeps> = {}): WebChatRouteDeps & { seen: Set<string>; calls: string[] } {
  const seen = new Set<string>();
  const calls: string[] = [];
  return {
    secrets: [SECRET],
    claimNonce: async (n) => (seen.has(n) ? false : (seen.add(n), true)),
    run: async (clientId, message) => (calls.push(`${clientId}:${message}`), { reply: "Hola!", handoff: false }),
    nowMs: NOW,
    ...over,
    seen,
    calls,
  };
}

const body = (o: object = {}) => JSON.stringify({ clientId: "cl-1", message: "¿Qué pizzas tienen?", ...o });

describe("POST /internal/web-chat (Worker)", () => {
  it("firma válida: responde y llama al agente con el clientId", async () => {
    const d = routeDeps();
    const res = await handleWebChat(signed(body()), d);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, reply: "Hola!", handoff: false });
    assert.deepEqual(d.calls, ["cl-1:¿Qué pizzas tienen?"]);
  });

  it("firma mala, secreto distinto, timestamp viejo o cuerpo alterado: 401 sin llamar al agente", async () => {
    const d = routeDeps();
    assert.equal((await handleWebChat(signed(body(), { secret: "x".repeat(40) }), d)).status, 401);
    assert.equal((await handleWebChat(signed(body(), { ts: NOW - 5 * 60_000 }), d)).status, 401);
    const tampered = signed(body());
    const forged = new Request(tampered.url, { method: "POST", headers: tampered.headers, body: body({ clientId: "otro" }) });
    assert.equal((await handleWebChat(forged, d)).status, 401);
    const noHeaders = new Request(`https://whatsapp-bot${WEB_CHAT_PATH}`, { method: "POST", body: body() });
    assert.equal((await handleWebChat(noHeaders, d)).status, 401);
    assert.equal(d.calls.length, 0);
  });

  it("una firma con la clave cruda (sin derivar) no vale", async () => {
    const d = routeDeps();
    const raw = signed(body());
    const ts = raw.headers.get(BOT_TIMESTAMP_HEADER)!;
    const nonce = crypto.randomUUID();
    const sig = signBotRequest(SECRET, { timestamp: ts, nonce, method: "POST", path: WEB_CHAT_PATH, body: body() });
    const req = new Request(raw.url, { method: "POST", headers: { [BOT_TIMESTAMP_HEADER]: ts, [BOT_NONCE_HEADER]: nonce, [BOT_SIGNATURE_HEADER]: sig }, body: body() });
    assert.equal((await handleWebChat(req, d)).status, 401);
  });

  it("solo se atiende por el host del service binding, no por el dominio público", () => {
    assert.equal(isWebChatRequest(new URL(`https://whatsapp-bot${WEB_CHAT_PATH}`)), true);
    assert.equal(isWebChatRequest(new URL(`https://bot.la-gambeta.com${WEB_CHAT_PATH}`)), false);
  });

  it("sin secreto configurado rechaza todo", async () => {
    const d = routeDeps({ secrets: [""] });
    assert.equal((await handleWebChat(signed(body()), d)).status, 401);
  });

  it("repetir la misma llamada (mismo nonce) es replay: 401 la segunda vez", async () => {
    const d = routeDeps();
    const nonce = crypto.randomUUID();
    assert.equal((await handleWebChat(signed(body(), { nonce }), d)).status, 200);
    assert.equal((await handleWebChat(signed(body(), { nonce }), d)).status, 401);
    assert.equal(d.calls.length, 1);
  });

  it("valida el cuerpo y el método", async () => {
    const d = routeDeps();
    assert.equal((await handleWebChat(signed(body({ message: "  " })), d)).status, 400);
    assert.equal((await handleWebChat(signed(body({ message: "a".repeat(2001) })), d)).status, 400);
    assert.equal((await handleWebChat(signed(body({ clientId: "../x" })), d)).status, 400);
    assert.equal((await handleWebChat(signed("no json"), d)).status, 400);
    assert.equal((await handleWebChat(new Request(`https://x${WEB_CHAT_PATH}`, { method: "GET" }), d)).status, 405);
  });

  it("si el agente falla responde 502", async () => {
    const d = routeDeps({ run: async () => { throw new Error("boom"); } });
    assert.equal((await handleWebChat(signed(body()), d)).status, 502);
  });
});

function fakeRepo() {
  const writes: string[] = [];
  const repo = {
    config: async () => ({ agente_activo: true, horario_apertura: "00:00", horario_cierre: "23:59", negocio_nombre: "Deli", bot_pedidos_activo: true }),
    menu: async () => [{ id: "p1", name: "Muzza", description: null, price: 9000, category: "Pizzas" }],
    carta: async () => [],
    zones: async () => [],
    latestOrder: async () => null,
    setTakeover: async () => { writes.push("takeover"); },
    createComplaint: async () => { writes.push("complaint"); return null; },
    saveOutbound: async () => { writes.push("saveOutbound"); },
    setMarketingOptIn: async () => { writes.push("optin"); return 0; },
  } as unknown as BotRepo;
  return { repo, writes };
}

function fakeRun(intent: string, final: string, tool?: string) {
  return async (_model: string, input: Record<string, unknown>) => {
    if ("response_format" in input) return { response: JSON.stringify({ intent, confidence: 0.95 }) };
    const used = (input.messages as { role: string }[]).some((m) => m.role === "tool");
    if (tool && !used) return { tool_calls: [{ name: tool, arguments: {} }] };
    return { response: final };
  };
}

const base = { appUrl: "https://app.test", portalUrl: "https://pedidos.test", log: () => {} };

describe("webChatTurn (agente sin WhatsApp)", () => {
  it("consulta de menú: usa get_menu y contesta sin escribir nada", async () => {
    const { repo, writes } = fakeRepo();
    const out = await webChatTurn("cl-1", "qué pizzas hay", { ...base, repo, run: fakeRun("consulta_menu", "Tenemos Muzza a $9.000", "get_menu") });
    assert.deepEqual(out, { reply: "Tenemos Muzza a $9.000", handoff: false });
    assert.deepEqual(writes, []);
  });

  it("quiere pedir: lo manda al portal, no cotiza ni crea pedidos", async () => {
    const { repo, writes } = fakeRepo();
    const out = await webChatTurn("cl-1", "quiero 2 muzzas", { ...base, repo, run: fakeRun("pedido_nuevo", "NO DEBE USARSE", "quote_order") });
    assert.match(out.reply, /https:\/\/pedidos\.test\/cliente/);
    assert.equal(out.handoff, false);
    assert.deepEqual(writes, []);
  });

  it("pide una persona: sugiere WhatsApp y no pausa nada", async () => {
    const { repo, writes } = fakeRepo();
    const out = await webChatTurn("cl-1", "quiero hablar con alguien", { ...base, repo, run: fakeRun("humano", "x") });
    assert.deepEqual(out, { reply: WEB_HANDOFF_REPLY, handoff: true });
    assert.deepEqual(writes, []);
  });

  it("handoff_to_human del modelo no existe en el chat web", async () => {
    const { repo, writes } = fakeRepo();
    const out = await webChatTurn("cl-1", "hola che", { ...base, repo, run: fakeRun("otro", "Dale, ¿en qué te ayudo?", "handoff_to_human") });
    assert.equal(out.handoff, false);
    assert.deepEqual(writes, []);
  });

  it("agente apagado: deriva a WhatsApp", async () => {
    const { repo } = fakeRepo();
    (repo as unknown as { config: () => Promise<object> }).config = async () => ({ agente_activo: false });
    const out = await webChatTurn("cl-1", "hola", { ...base, repo, run: fakeRun("saludo", "x") });
    assert.equal(out.handoff, true);
  });
});

describe("askWebAgent (app)", () => {
  const okBinding = (seen: Request[]): WhatsappBotBinding => ({
    fetch: async (req) => (seen.push(req.clone()), Response.json({ ok: true, reply: "Hola desde el bot", handoff: false })),
  });

  it("firma la llamada de forma que el Worker la acepta", async () => {
    const seen: Request[] = [];
    const out = await askWebAgent("cl-1", "hola", { binding: okBinding(seen), secret: SECRET });
    assert.deepEqual(out, { reply: "Hola desde el bot", handoff: false });
    const d = routeDeps({ nowMs: Date.now() });
    const res = await handleWebChat(seen[0], d);
    assert.equal(res.status, 200);
    assert.deepEqual(d.calls, ["cl-1:hola"]);
  });

  it("sin binding, sin secreto, error HTTP o respuesta rara: null", async () => {
    assert.equal(await askWebAgent("c", "m", { binding: null, secret: SECRET }), null);
    assert.equal(await askWebAgent("c", "m", { binding: okBinding([]), secret: "corto" }), null);
    assert.equal(await askWebAgent("c", "m", { binding: { fetch: async () => new Response("x", { status: 502 }) }, secret: SECRET }), null);
    assert.equal(await askWebAgent("c", "m", { binding: { fetch: async () => Response.json({ nada: 1 }) }, secret: SECRET }), null);
    assert.equal(await askWebAgent("c", "m", { binding: { fetch: async () => { throw new Error("net"); } }, secret: SECRET }), null);
  });

  it("timeout: devuelve null", async () => {
    const slow: WhatsappBotBinding = {
      fetch: (req) => new Promise((_, reject) => req.signal.addEventListener("abort", () => reject(new Error("abort")))),
    };
    assert.equal(await askWebAgent("c", "m", { binding: slow, secret: SECRET, timeoutMs: 20 }), null);
  });
});

describe("firma del Worker", () => {
  it("la copia del Worker es idéntica a la de la app", async () => {
    const { readFileSync } = await import("node:fs");
    const norm = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
    assert.equal(norm("workers/whatsapp-bot/src/internal-signature.ts"), norm("src/lib/bot-internal/signature.ts"));
  });
});
