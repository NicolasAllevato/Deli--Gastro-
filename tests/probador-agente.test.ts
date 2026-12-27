/** Probador del admin: el agente real de WhatsApp (`processTurn`) sin escribir nada, sin mandar mensajes y sin pedidos. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTestDb } from "./helpers/sqlite-d1.ts";
import type { SqlDatabase } from "../src/lib/data/sql.ts";
import { testChatTurn, type TestChatMessage } from "../workers/whatsapp-bot/src/bot/test-chat.ts";
import {
  handleTestChat, isTestChatRequest, parseTestChatHistory, TEST_CHAT_MAX_BODY_BYTES, TEST_CHAT_PATH, type TestChatRouteDeps,
} from "../workers/whatsapp-bot/src/test-chat-route.ts";
import { handleWebChat, WEB_CHAT_PATH, type WebChatRouteDeps } from "../workers/whatsapp-bot/src/web-chat-route.ts";
import { d1BotRepo } from "../workers/whatsapp-bot/src/repo/d1.ts";
import { askTestAgent, TEST_AGENT_TIMEOUT_MS } from "../src/lib/chat/test-agent.ts";
import type { WhatsappBotBinding } from "../src/lib/chat/web-agent.ts";
import { avisosOf, historyOf, type Item } from "../src/app/admin/agente/avisos.ts";
import {
  BOT_NONCE_HEADER, BOT_SIGNATURE_HEADER, BOT_TIMESTAMP_HEADER, deriveTestChatKey, deriveWebChatKey, signBotRequest,
} from "../src/lib/bot-internal/signature.ts";
import type { BotRepo } from "../workers/whatsapp-bot/src/repo/types.ts";

const SECRET = "s".repeat(40);
const NOW = 1_800_000_000_000;
const OPEN_CONFIG = { agente_activo: true, horario_apertura: "00:00", horario_cierre: "23:59", dias_abierto: [0, 1, 2, 3, 4, 5, 6], negocio_nombre: "Deli" };
const MENU = [{ id: "p1", name: "Muzza", description: null, price: 9000, category: "Pizzas" }];

/** Repo real "espía": solo se permiten las lecturas del negocio; tocar cualquier otro método es un error. */
function spyRepo(config: Record<string, unknown> = OPEN_CONFIG) {
  const touched: string[] = [];
  const allowed: Record<string, unknown> = {
    config: async () => config,
    menu: async () => MENU,
    zones: async () => [],
    carta: async () => [],
    optionGroups: async () => ({}),
    vocabulary: async () => [],
    searchKnowledge: async () => [],
    lessons: async () => [],
  };
  const repo = new Proxy({} as BotRepo, {
    get: (_t, prop: string) => {
      if (prop in allowed) return allowed[prop];
      return () => {
        touched.push(prop);
        throw new Error(`El probador tocó ${prop} del repo real`);
      };
    },
  });
  return { repo, touched };
}

interface Seen {
  classifier: string[];
  responder: { role: string; content?: unknown }[][];
}

function fakeRun(intent: string, final: string | ((n: number) => string), seen?: Seen) {
  let n = 0;
  return async (_model: string, input: Record<string, unknown>) => {
    const messages = input.messages as { role: string; content?: unknown }[];
    if ("response_format" in input) {
      seen?.classifier.push(JSON.stringify(messages));
      return { response: JSON.stringify({ intent, confidence: 0.95 }) };
    }
    seen?.responder.push(messages);
    return { response: typeof final === "function" ? final(n++) : final };
  };
}

const base = { appUrl: "https://app.test", portalUrl: "https://pedidos.test", log: () => {} };
const user = (content: string): TestChatMessage => ({ role: "user", content });
const bot = (content: string): TestChatMessage => ({ role: "assistant", content });

describe("testChatTurn (el agente real, sin efectos)", () => {
  it("consulta de menú: contesta con el agente y no toca nada del repo real fuera de las lecturas", async () => {
    const { repo, touched } = spyRepo();
    const out = await testChatTurn([bot("¡Hola!"), user("qué pizzas hay")], { ...base, repo, run: fakeRun("consulta_menu", "Tenemos Muzza a $9.000") });
    assert.equal(out.replies.length, 1);
    assert.match(out.replies[0], /^Tenemos Muzza a \$9\.000/);
    assert.equal(out.outcome, "answered");
    assert.equal(out.handoff, null);
    assert.deepEqual(touched, []);
  });

  it("sigue el hilo: el segundo mensaje recibe lo hablado antes", async () => {
    const { repo } = spyRepo();
    const seen: Seen = { classifier: [], responder: [] };
    await testChatTurn(
      [user("hola, tienen sin tacc?"), bot("Sí, tenemos pizzas sin TACC"), user("y cuánto sale la muzza")],
      { ...base, repo, run: fakeRun("consulta_menu", "La Muzza sale $9.000", seen) },
    );
    const context = JSON.stringify(seen.responder.at(-1));
    assert.match(context, /sin tacc/);
    assert.match(context, /Sí, tenemos pizzas sin TACC/);
    assert.match(context, /cuánto sale la muzza/);
  });

  it("el primer mensaje saluda como en WhatsApp (charla nueva)", async () => {
    const { repo } = spyRepo();
    const out = await testChatTurn([user("hola")], { ...base, repo, run: fakeRun("saludo", "x") });
    assert.equal(out.outcome, "greeted");
    assert.match(out.replies[0], /^¡Hola/);
  });

  it("varias respuestas del turno salen en orden, cada una en su burbuja", async () => {
    const { repo } = spyRepo();
    const long = "Una respuesta larga. ".repeat(220);
    const out = await testChatTurn([user("hola, qué pizzas tienen y a qué precio?")], { ...base, repo, run: fakeRun("consulta_menu", long) });
    assert.equal(out.replies.length, 2);
    assert.match(out.replies[0], /^¡Hola/);
    assert.match(out.replies[1], /^Una respuesta larga/);
  });

  it("una charla larga no dispara el tope de mensajes por minuto", async () => {
    const { repo } = spyRepo();
    const history: TestChatMessage[] = [];
    for (let i = 0; i < 19; i++) history.push(user(`consulta ${i}`), bot(`respuesta ${i}`));
    history.push(user("y las empanadas?"));
    const out = await testChatTurn(history, { ...base, repo, run: fakeRun("consulta_menu", "Hay de carne y de humita") });
    assert.equal(out.outcome, "answered");
  });

  it("pide una persona: informa la derivación sin pausar nada en el repo real", async () => {
    const { repo, touched } = spyRepo();
    const out = await testChatTurn([bot("¡Hola!"), user("quiero hablar con una persona")], { ...base, repo, run: fakeRun("humano", "x") });
    assert.equal(out.outcome, "answered");
    assert.ok(out.handoff);
    assert.equal(out.replies.length, 1);
    assert.deepEqual(touched, []);
  });

  it("un reclamo queda como ticket en memoria y se informa con su motivo", async () => {
    const { repo, touched } = spyRepo();
    const out = await testChatTurn([bot("¡Hola!"), user("la pizza llegó fría y me faltó una bebida")], { ...base, repo, run: fakeRun("humano", "x") });
    assert.equal(out.outcome, "ticket");
    assert.match(out.handoff?.motivo ?? "", /llegó fría/);
    assert.deepEqual(touched, []);
  });

  it("bot apagado: no contesta y lo informa", async () => {
    const { repo } = spyRepo({ ...OPEN_CONFIG, agente_activo: false });
    const out = await testChatTurn([user("hola")], { ...base, repo, run: fakeRun("saludo", "x") });
    assert.deepEqual(out.replies, []);
    assert.equal(out.outcome, "inactive");
    assert.deepEqual(avisosOf(out).length, 1);
  });

  it("un pedido cae en la derivación a la web, sin llamar a la app, aunque los pedidos del bot estén prendidos", async () => {
    const { repo, touched } = spyRepo({ ...OPEN_CONFIG, bot_orders_enabled: true });
    const originalFetch = globalThis.fetch;
    const calls: string[] = [];
    globalThis.fetch = (async (input: unknown) => (calls.push(String(input)), new Response("{}"))) as typeof fetch;
    try {
      const out = await testChatTurn([bot("¡Hola!"), user("quiero 2 muzzas a Juramento 1500")], { ...base, repo, run: fakeRun("pedido_nuevo", "NO DEBE USARSE") });
      assert.equal(out.outcome, "order_redirect");
      assert.match(out.replies[0], /https:\/\/pedidos\.test\/cliente/);
      assert.match(out.replies[0], /Podés hacer tu pedido/);
    } finally {
      globalThis.fetch = originalFetch;
    }
    assert.deepEqual(calls, []);
    assert.deepEqual(touched, []);
  });

  it("el historial tiene que terminar en un mensaje del cliente", async () => {
    const { repo } = spyRepo();
    await assert.rejects(testChatTurn([user("hola"), bot("chau")], { ...base, repo, run: fakeRun("saludo", "x") }));
  });

  it("con la base real (D1) que falla ante INSERT, UPDATE o DELETE: el turno completo anda y nada se escribe", async () => {
    const db = createTestDb();
    const put = db.raw.prepare("INSERT INTO global_config (key, value) VALUES (?, ?)");
    for (const [k, v] of Object.entries(OPEN_CONFIG)) put.run(k, JSON.stringify(v));
    const writes: string[] = [];
    const guarded: SqlDatabase = {
      ...db,
      prepare: (sql: string) => {
        if (/^\s*(insert|update|delete|replace)\b/i.test(sql)) {
          writes.push(sql.slice(0, 60));
          throw new Error("escritura en el probador");
        }
        return db.prepare(sql);
      },
      batch: async () => {
        writes.push("batch");
        throw new Error("escritura en el probador");
      },
    };
    const repo = d1BotRepo(guarded);
    const cases: [string, string, TestChatMessage[]][] = [
      ["consulta_menu", "Hay Muzza", [bot("¡Hola!"), user("qué pizzas hay")]],
      ["humano", "x", [bot("¡Hola!"), user("quiero hablar con una persona")]],
      ["humano", "x", [bot("¡Hola!"), user("la pizza llegó fría")]],
      ["pedido_nuevo", "x", [bot("¡Hola!"), user("quiero 2 muzzas a Juramento 1500")]],
      ["saludo", "x", [user("hola")]],
    ];
    for (const [intent, final, history] of cases) await testChatTurn(history, { ...base, repo, run: fakeRun(intent, final) });
    assert.deepEqual(writes, []);
    const before = db.raw.prepare("SELECT count(*) AS n FROM wa_messages").get() as { n: number };
    assert.equal(before.n, 0);
  });
});

function signedTest(body: string, over: { key?: (s: string) => string; nonce?: string; ts?: number; secret?: string; host?: string } = {}): Request {
  const timestamp = String(Math.floor((over.ts ?? NOW) / 1000));
  const nonce = over.nonce ?? crypto.randomUUID();
  const signature = signBotRequest((over.key ?? deriveTestChatKey)(over.secret ?? SECRET), { timestamp, nonce, method: "POST", path: TEST_CHAT_PATH, body });
  return new Request(`https://${over.host ?? "whatsapp-bot"}${TEST_CHAT_PATH}`, {
    method: "POST",
    headers: { [BOT_TIMESTAMP_HEADER]: timestamp, [BOT_NONCE_HEADER]: nonce, [BOT_SIGNATURE_HEADER]: signature },
    body,
  });
}

function routeDeps(over: Partial<TestChatRouteDeps> = {}): TestChatRouteDeps & { calls: TestChatMessage[][] } {
  const seen = new Set<string>();
  const calls: TestChatMessage[][] = [];
  return {
    secrets: [SECRET],
    claimNonce: async (n) => (seen.has(n) ? false : (seen.add(n), true)),
    run: async (history) => (calls.push(history), { replies: ["Hola!", "¿Qué te sirvo?"], outcome: "answered", handoff: null }),
    nowMs: NOW,
    ...over,
    calls,
  };
}

const body = (history: unknown = [{ role: "user", content: "¿Qué pizzas tienen?" }]) => JSON.stringify({ history });

describe("POST /internal/test-chat (Worker)", () => {
  it("firma válida: devuelve las respuestas, el resultado y la derivación", async () => {
    const d = routeDeps();
    const res = await handleTestChat(signedTest(body()), d);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, replies: ["Hola!", "¿Qué te sirvo?"], outcome: "answered", handoff: null });
    assert.equal(d.calls.length, 1);
  });

  it("rechaza firma mala, secreto distinto, timestamp viejo, cuerpo alterado o sin cabeceras", async () => {
    const d = routeDeps();
    assert.equal((await handleTestChat(signedTest(body(), { secret: "x".repeat(40) }), d)).status, 401);
    assert.equal((await handleTestChat(signedTest(body(), { ts: NOW - 5 * 60_000 }), d)).status, 401);
    const tampered = signedTest(body());
    const forged = new Request(tampered.url, { method: "POST", headers: tampered.headers, body: body([{ role: "user", content: "otro" }]) });
    assert.equal((await handleTestChat(forged, d)).status, 401);
    assert.equal((await handleTestChat(new Request(`https://whatsapp-bot${TEST_CHAT_PATH}`, { method: "POST", body: body() }), d)).status, 401);
    assert.equal(d.calls.length, 0);
  });

  it("la firma del chat web del portal no vale en esta ruta (ni la del probador en la del portal)", async () => {
    const d = routeDeps();
    assert.equal((await handleTestChat(signedTest(body(), { key: deriveWebChatKey }), d)).status, 401);
    assert.equal((await handleTestChat(signedTest(body(), { key: (s) => s }), d)).status, 401);
    assert.equal(d.calls.length, 0);

    const web: WebChatRouteDeps = { secrets: [SECRET], claimNonce: async () => true, run: async () => ({ reply: "x", handoff: false }), nowMs: NOW };
    const webBody = JSON.stringify({ clientId: "cl-1", message: "hola" });
    const timestamp = String(Math.floor(NOW / 1000));
    const nonce = crypto.randomUUID();
    const signature = signBotRequest(deriveTestChatKey(SECRET), { timestamp, nonce, method: "POST", path: WEB_CHAT_PATH, body: webBody });
    const req = new Request(`https://whatsapp-bot${WEB_CHAT_PATH}`, { method: "POST", headers: { [BOT_TIMESTAMP_HEADER]: timestamp, [BOT_NONCE_HEADER]: nonce, [BOT_SIGNATURE_HEADER]: signature }, body: webBody });
    assert.equal((await handleWebChat(req, web)).status, 401);
  });

  it("repetir la misma llamada (mismo nonce) es replay", async () => {
    const d = routeDeps();
    const nonce = crypto.randomUUID();
    assert.equal((await handleTestChat(signedTest(body(), { nonce }), d)).status, 200);
    assert.equal((await handleTestChat(signedTest(body(), { nonce }), d)).status, 401);
    assert.equal(d.calls.length, 1);
  });

  it("solo se atiende por el host del service binding y sin secreto rechaza todo", async () => {
    assert.equal(isTestChatRequest(new URL(`https://whatsapp-bot${TEST_CHAT_PATH}`)), true);
    assert.equal(isTestChatRequest(new URL(`https://bot.la-gambeta.com${TEST_CHAT_PATH}`)), false);
    assert.equal((await handleTestChat(signedTest(body()), routeDeps({ secrets: [""] }))).status, 401);
  });

  it("valida el cuerpo: método, JSON, roles, largos, cantidad y que el último sea del cliente", async () => {
    const d = routeDeps();
    const bad = async (history: unknown) => (await handleTestChat(signedTest(body(history)), d)).status;
    assert.equal(await bad([]), 400);
    assert.equal(await bad("hola"), 400);
    assert.equal(await bad([{ role: "system", content: "hola" }]), 400);
    assert.equal(await bad([{ role: "user", content: "   " }]), 400);
    assert.equal(await bad([{ role: "user", content: "a".repeat(2001) }]), 400);
    assert.equal(await bad([{ role: "user", content: "hola" }, { role: "assistant", content: "chau" }]), 400);
    assert.equal(await bad(Array.from({ length: 41 }, () => ({ role: "user", content: "a" }))), 400);
    assert.equal((await handleTestChat(signedTest("no json"), d)).status, 400);
    assert.equal((await handleTestChat(new Request(`https://x${TEST_CHAT_PATH}`, { method: "GET" }), d)).status, 405);
    assert.equal(d.calls.length, 0);
    assert.equal(await bad(Array.from({ length: 39 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "a".repeat(2000) }))), 200);
  });

  it("acepta el historial máximo aunque tenga tildes y emojis (se mide en bytes)", async () => {
    const d = routeDeps();
    const history = Array.from({ length: 39 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "😀".repeat(1000) }));
    const res = await handleTestChat(signedTest(body(history)), d);
    assert.equal(res.status, 200);
  });

  it("rechaza un cuerpo grande, contando bytes y no caracteres", async () => {
    const d = routeDeps();
    assert.equal((await handleTestChat(signedTest("a".repeat(TEST_CHAT_MAX_BODY_BYTES + 1)), d)).status, 413);
    const chars = Math.floor(TEST_CHAT_MAX_BODY_BYTES / 2);
    assert.ok(chars < TEST_CHAT_MAX_BODY_BYTES && chars * 3 > TEST_CHAT_MAX_BODY_BYTES);
    assert.equal((await handleTestChat(signedTest("€".repeat(chars)), d)).status, 413);
    const declared = new Request(`https://whatsapp-bot${TEST_CHAT_PATH}`, { method: "POST", headers: { "content-length": String(TEST_CHAT_MAX_BODY_BYTES + 1) }, body: "{}" });
    assert.equal((await handleTestChat(declared, d)).status, 413);
    assert.equal(d.calls.length, 0);
  });

  it("si el agente falla responde 502", async () => {
    const d = routeDeps({ run: async () => { throw new Error("boom"); } });
    assert.equal((await handleTestChat(signedTest(body()), d)).status, 502);
  });

  it("parseTestChatHistory recorta los espacios de cada mensaje", () => {
    assert.deepEqual(parseTestChatHistory({ history: [{ role: "user", content: "  hola  " }] }), [{ role: "user", content: "hola" }]);
  });
});

describe("askTestAgent (app)", () => {
  const history: TestChatMessage[] = [{ role: "user", content: "hola" }];
  const okJson = { ok: true, replies: ["Hola!"], outcome: "answered", handoff: null };

  it("firma la llamada de forma que el Worker la acepta", async () => {
    const seen: Request[] = [];
    const binding: WhatsappBotBinding = { fetch: async (req) => (seen.push(req.clone()), Response.json(okJson)) };
    const out = await askTestAgent(history, { binding, secret: SECRET });
    assert.deepEqual(out, { ok: true, result: { replies: ["Hola!"], outcome: "answered", handoff: null } });
    const d = routeDeps({ nowMs: Date.now() });
    assert.equal((await handleTestChat(seen[0], d)).status, 200);
    assert.deepEqual(d.calls, [history]);
  });

  it("sin binding o sin secreto usable: lo dice sin llamar", async () => {
    assert.deepEqual(await askTestAgent(history, { binding: null, secret: SECRET }), { ok: false, failure: "no_binding" });
    const binding: WhatsappBotBinding = { fetch: async () => { throw new Error("no debía llamar"); } };
    assert.deepEqual(await askTestAgent(history, { binding, secret: "corto" }), { ok: false, failure: "no_secret" });
  });

  it("error HTTP, respuesta rara o red caída: falla", async () => {
    const fails = async (fetch: WhatsappBotBinding["fetch"]) => (await askTestAgent(history, { binding: { fetch }, secret: SECRET })).ok;
    assert.equal(await fails(async () => new Response("x", { status: 502 })), false);
    assert.equal(await fails(async () => Response.json({ nada: 1 })), false);
    assert.equal(await fails(async () => Response.json({ ...okJson, replies: [""] })), false);
    assert.equal(await fails(async () => { throw new Error("net"); }), false);
  });

  it("timeout: corta y lo informa como timeout", async (t) => {
    // El recolector de Node puede llevarse la señal o el Request antes del corte: sin estas referencias el test se cuelga a veces.
    const held: unknown[] = [];
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    t.mock.method(AbortSignal, "timeout", (ms: number) => {
      const signal = timeout(ms);
      held.push(signal);
      return signal;
    });
    const slow: WhatsappBotBinding = {
      fetch: (req) => new Promise((_, reject) => {
        held.push(req);
        req.signal.addEventListener("abort", () => reject(req.signal.reason));
      }),
    };
    assert.deepEqual(await askTestAgent(history, { binding: slow, secret: SECRET, timeoutMs: 20 }), { ok: false, failure: "timeout" });
    assert.equal(held.length, 2);
  });

  it("el tiempo límite alcanza para un turno completo", () => {
    assert.ok(TEST_AGENT_TIMEOUT_MS >= 45_000);
  });
});

describe("avisos del probador", () => {
  const none = { replies: ["hola"], outcome: "answered", handoff: null };
  it("una respuesta normal no lleva aviso", () => assert.deepEqual(avisosOf(none), []));
  it("avisa derivación, apagado y pedido", () => {
    assert.match(avisosOf({ ...none, handoff: { motivo: "Pidió hablar con una persona" } })[0], /pasaría esta charla a una persona/);
    assert.match(avisosOf({ replies: [], outcome: "inactive", handoff: null })[0], /apagado/);
    assert.match(avisosOf({ ...none, outcome: "order_redirect" })[0], /El probador no los arma/);
  });
  it("sin respuesta y sin motivo conocido, lo dice igual", () => {
    assert.match(avisosOf({ replies: [], outcome: "rate_silent", handoff: null })[0], /no contestó/);
  });
});

describe("historial que manda la pantalla", () => {
  it("recorta charlas y respuestas largas, deja afuera los avisos y termina en el cliente", () => {
    const items: Item[] = [
      ...Array.from({ length: 50 }, (_, i): Item => ({ kind: "msg", role: i % 2 ? "assistant" : "user", content: i === 49 ? "a".repeat(5000) : `m${i}` })),
      { kind: "aviso", text: "no se reenvía" },
      { kind: "msg", role: "user", content: "última" },
    ];
    const history = historyOf(items);
    assert.equal(history.length, 40);
    assert.deepEqual(history.at(-1), { role: "user", content: "última" });
    assert.equal(history.at(-2)?.content.length, 2000);
    assert.ok(!JSON.stringify(history).includes("no se reenvía"));
  });
});
