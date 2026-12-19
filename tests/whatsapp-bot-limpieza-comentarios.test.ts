/** Comportamiento corregido junto con la limpieza de comentarios: tope de unidades configurado, estado real del pedido y reclamos con reintento. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { asksHugeQuantity, processTurn, SAFE_FALLBACK, empanadaHint, type TurnDeps } from "../workers/whatsapp-bot/src/bot/turn.ts";
import { settingsFromConfig } from "../workers/whatsapp-bot/src/bot/settings.ts";
import type { OrdersClient, OrderResponse } from "../workers/whatsapp-bot/src/orders/client.ts";
import type { BotRepo, ComplaintInput, ComplaintTicket } from "../workers/whatsapp-bot/src/repo/types.ts";

const PHONE = "5491100000009";
const OPEN = { agente_activo: true, horario_apertura: "00:00", horario_cierre: "23:59", negocio_nombre: "Deli", bot_orders_enabled: true };

describe("tope de unidades: se usa el configurado (bot_max_units)", () => {
  it("settingsFromConfig lee bot_max_units y usa 12 por defecto (igual que el servidor)", () => {
    assert.equal(settingsFromConfig({}).maxUnits, 12);
    assert.equal(settingsFromConfig({ bot_max_units: 30 }).maxUnits, 30);
    assert.equal(settingsFromConfig({ bot_max_units: "0" }).maxUnits, 12);
  });

  it("asksHugeQuantity compara contra el tope que recibe", () => {
    assert.equal(asksHugeQuantity("quiero 20 empanadas", 12), true);
    assert.equal(asksHugeQuantity("quiero 20 empanadas", 30), false);
    assert.equal(asksHugeQuantity("quiero 12 empanadas", 12), false);
  });

  it("asksHugeQuantity con tope 12 no dispara con horarios, personas ni distancias", () => {
    for (const frase of [
      "una muzza para las 21 horas",
      "somos 15 personas, mandame 3 muzzas",
      "una pizza para dentro de 30 minutos",
      "una muzza para las 21 hs",
      "retiro a las 21:30 una muzza",
      "vivo a 20 cuadras, una muzza",
      "una muzza para las 21 para cenar",
    ]) assert.equal(asksHugeQuantity(frase, 12), false, frase);
  });

  it("asksHugeQuantity con tope 12 sigue detectando cantidades grandes", () => {
    assert.equal(asksHugeQuantity("18 de carne", 12), true);
    assert.equal(asksHugeQuantity("docena y media de empanadas", 12), true);
    assert.equal(asksHugeQuantity("docena y media de empanadas", 24), false);
  });

  it("el aviso de empanadas no dice que no hay máximo", () => {
    assert.doesNotMatch(empanadaHint("150 empanadas de carne") ?? "", /NO existe ningún máximo|hasta 100/);
    assert.match(empanadaHint("150 empanadas de carne") ?? "", /una persona/);
  });
});

interface WorldOptions {
  config?: Record<string, unknown>;
  intent: string;
  draft?: string;
  toolCalls?: Array<{ name: string; arguments: unknown }>;
  status?: OrderResponse;
  createComplaint?: (input: ComplaintInput, attempt: number) => Promise<ComplaintTicket | null>;
}

function world(opts: WorldOptions) {
  const sent: string[] = [];
  const logs: Array<{ message: string; detail: unknown }> = [];
  const takeovers: string[] = [];
  let attempts = 0;
  const ticket: ComplaintTicket = { id: "r1", numero: 7, created: true, categoria: "otro", orderId: null, fotos: 0, createdAt: new Date() };
  const repo: BotRepo = {
    getConversation: async (phone) => ({ id: "c1", phone, clientId: "cl1", displayName: "Ana", humanTakeover: false }),
    history: async () => [{ direction: "in", body: "hola" }],
    inboundCounts: async () => ({ lastMinute: 1, lastDay: 1 }),
    config: async () => ({ ...OPEN, ...opts.config }),
    menu: async () => [],
    zones: async () => [],
    latestOrder: async () => null,
    setTakeover: async (id) => { takeovers.push(id); },
    setMarketingOptIn: async () => 1,
    saveOutbound: async (_c, _w, body) => { sent.push(body); },
    saveTranscript: async () => {},
    lastOutboundAt: async () => new Date(),
    ...(opts.createComplaint
      ? { createComplaint: async (input: ComplaintInput) => opts.createComplaint!(input, ++attempts), openComplaint: async () => null }
      : {}),
  };
  const ok = (data: Record<string, unknown>): OrderResponse => ({ ok: true, status: 200, data: { ok: true, ...data } });
  const orders: OrdersClient = {
    quote: async () => ok({}),
    confirm: async () => ok({}),
    cancel: async () => ok({}),
    status: async () => opts.status ?? ok({ found: false }),
  };
  const run: TurnDeps["run"] = async (_m, input) => {
    if ("response_format" in input) return { response: JSON.stringify({ intent: opts.intent, confidence: 0.95 }) };
    const toolCalls = opts.toolCalls ?? [];
    const used = (input.messages as { role: string }[]).filter((m) => m.role === "tool").length;
    if (used < toolCalls.length) return { tool_calls: [toolCalls[used]] };
    return { response: opts.draft ?? "Dale 😊" };
  };
  let n = 0;
  const deps: TurnDeps = {
    repo, run, transcribe: async () => null, send: async () => `o-${++n}`, appUrl: "https://dely.opsyn.app", orders,
    log: (message, detail) => { logs.push({ message, detail }); }, complaintRetryDelaysMs: [0, 0],
  };
  const send = (text: string) => processTurn({ phone: PHONE, text, wamids: ["w1"], audios: [], receivedAt: 0 }, deps);
  return { send, sent, logs, takeovers, attempts: () => attempts, ticket };
}

describe("pedido por encima del tope configurado", () => {
  it("con bot_max_units 12, 20 unidades las toma una persona", async () => {
    const w = world({ intent: "pedido_nuevo", config: { bot_max_units: 12 } });
    assert.equal(await w.send("quiero 20 empanadas de carne"), "answered");
    assert.deepEqual(w.takeovers, ["c1"]);
  });

  it("con bot_max_units 50, 20 unidades siguen el camino normal", async () => {
    const w = world({ intent: "pedido_nuevo", config: { bot_max_units: 50 }, draft: "¿A qué dirección te lo mandamos?" });
    await w.send("quiero 20 empanadas de carne");
    assert.deepEqual(w.takeovers, []);
    assert.match(w.sent.join("\n"), /dirección/);
  });
});

describe("el modelo afirma un estado del pedido: se responde con el estado real", () => {
  const CLAIM = "¡Listo! Tu pedido está en camino.";
  const found = (data: Record<string, unknown>): OrderResponse => ({ ok: true, status: 200, data: { ok: true, found: true, ...data } });

  it("pedido en efectivo en preparación: dice el estado real y no nombra Mercado Pago", async () => {
    const w = world({ intent: "consulta_local", draft: CLAIM, status: found({ order_code: "#AB12", status: "en preparacion", minutes_since_order: 5 }) });
    assert.equal(await w.send("¿qué onda?"), "output_blocked");
    assert.match(w.sent.at(-1)!, /#AB12 está en preparación/);
    assert.doesNotMatch(w.sent.join("\n"), /Mercado Pago/);
  });

  it("pago de Mercado Pago pendiente: ahí sí lo nombra", async () => {
    const w = world({ intent: "consulta_local", draft: CLAIM, status: found({ awaiting_payment: true, payment_url: "https://mpago.la/x", total: 100, expires_at: "x" }) });
    await w.send("¿qué onda?");
    assert.match(w.sent.at(-1)!, /esperando el pago con Mercado Pago/);
  });

  it("si no se puede leer el estado: respuesta neutra sin Mercado Pago", async () => {
    const w = world({ intent: "consulta_local", draft: CLAIM, status: { ok: false, kind: "network", status: 0, code: "network", error: "x" } });
    await w.send("¿qué onda?");
    assert.equal(w.sent.at(-1), SAFE_FALLBACK.state);
    assert.doesNotMatch(SAFE_FALLBACK.state, /Mercado Pago|acredite/);
  });
});

describe("reclamo: siempre ticket, con reintentos", () => {
  const QUEJA = "quiero hacer un reclamo, el pedido llegó frío";

  it("si falla dos veces y la tercera registra, hay ticket y se deriva", async () => {
    const w = world({ intent: "humano", createComplaint: async (_i, attempt) => (attempt < 3 ? null : { ...w.ticket }) });
    assert.equal(await w.send(QUEJA), "ticket");
    assert.equal(w.attempts(), 3);
    assert.deepEqual(w.takeovers, ["c1"]);
    assert.match(w.sent.join("\n"), /reclamo #7/);
  });

  it("si lanza en el primer intento, reintenta y registra", async () => {
    const w = world({ intent: "humano", createComplaint: async (_i, attempt) => { if (attempt === 1) throw new Error("D1 caída"); return { ...w.ticket }; } });
    assert.equal(await w.send(QUEJA), "ticket");
    assert.equal(w.attempts(), 2);
  });

  it("si nunca registra: deja constancia en el log y sigue derivando sin ticket", async () => {
    const w = world({ intent: "humano", createComplaint: async () => { throw new Error("D1 caída"); } });
    assert.equal(await w.send(QUEJA), "answered");
    assert.equal(w.attempts(), 3);
    assert.deepEqual(w.takeovers, ["c1"]);
    const entry = w.logs.find((l) => l.message.includes("RECLAMO SIN REGISTRAR"));
    assert.ok(entry, "queda constancia");
    assert.equal((entry!.detail as { attempts: number; error: string }).attempts, 3);
    assert.equal((entry!.detail as { error: string }).error, "D1 caída");
  });
});

describe("local cerrado: el aviso no afirma un registro que no existe", () => {
  const CLOSED = { horario_apertura: "03:00", horario_cierre: "03:01" };
  const QUEJA = "quiero hacer un reclamo, el pedido llegó frío";

  it("cerrado y falla el alta: texto honesto, sin «dejé registrado»", async () => {
    const w = world({ intent: "humano", config: CLOSED, createComplaint: async () => null });
    assert.equal(await w.send(QUEJA), "ticket");
    const text = w.sent.at(-1)!;
    assert.match(text, /No pude registrarlo en el sistema en este momento/);
    assert.match(text, /03:00/);
    assert.doesNotMatch(text, /dejé registrado|Lo registramos/);
  });

  it("cerrado y el alta funciona: texto actual con el número de reclamo", async () => {
    const w = world({ intent: "humano", config: CLOSED, createComplaint: async () => ({ ...w.ticket }) });
    assert.equal(await w.send(QUEJA), "ticket");
    assert.match(w.sent.at(-1)!, /Lo registramos \(reclamo #7\)\. Te contactamos cuando abramos a las 03:00\./);
  });

  it("abierto y falla el alta: solo deriva, sin afirmar un registro", async () => {
    const w = world({ intent: "humano", createComplaint: async () => null });
    assert.equal(await w.send(QUEJA), "answered");
    assert.doesNotMatch(w.sent.at(-1)!, /registr/i);
  });

  it("consulta sin ticket, entrenamiento y local abierto: no promete respuesta", async () => {
    const w = world({
      intent: "consulta_local", config: { bot_modo_entrenamiento: true }, createComplaint: async () => null,
      toolCalls: [{ name: "handoff_to_human", arguments: { reason: "consulta: ¿hacen sin gluten?" } }, { name: "handoff_to_human", arguments: { reason: "consulta: ¿hacen sin gluten?" } }],
    });
    await w.send("¿hacen pizza sin gluten?");
    const text = w.sent.at(-1)!;
    assert.match(text, /no pude registrarla en el sistema en este momento/);
    assert.doesNotMatch(text, /te escribimos por acá/);
  });

  it("consulta con ticket en entrenamiento: sin cambios", async () => {
    const w = world({
      intent: "consulta_local", config: { bot_modo_entrenamiento: true }, createComplaint: async () => ({ ...w.ticket }),
      toolCalls: [{ name: "handoff_to_human", arguments: { reason: "consulta: ¿hacen sin gluten?" } }, { name: "handoff_to_human", arguments: { reason: "consulta: ¿hacen sin gluten?" } }],
    });
    await w.send("¿hacen pizza sin gluten?");
    assert.doesNotMatch(w.sent.at(-1)!, /no pude registrarla/);
  });
});
