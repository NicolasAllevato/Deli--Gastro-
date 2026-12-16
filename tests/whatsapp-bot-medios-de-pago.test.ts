import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import {
  QUOTE_MARKER, PAYMENT_QUESTION, paymentMethodsOf, requestedPayment, summaryForOnlyMethod, switchedAfterRejection, renderQuoteSummary, chosenPayment,
} from "../workers/whatsapp-bot/src/orders/flow.ts";
import { processTurn, type TurnDeps } from "../workers/whatsapp-bot/src/bot/turn.ts";
import { settingsFromConfig } from "../workers/whatsapp-bot/src/bot/settings.ts";
import type { OrdersClient, OrderResponse } from "../workers/whatsapp-bot/src/orders/client.ts";
import type { BotRepo, HistoryItem } from "../workers/whatsapp-bot/src/repo/types.ts";

const PHONE = "5491100000011";
const PID = "11111111-1111-4111-8111-111111111111";
const NO_METHODS = "El local no tiene medios de pago habilitados en este momento.";
const quoteCall = { name: "quote_order", arguments: { items: [{ product_id: PID, qty: 1 }], address: "Rivadavia 5000" } };

interface Options {
  /** Lo que informa el servidor al cotizar; undefined = app vieja (sin el campo). */
  quoteMethods?: string[];
  /** Medios que acepta el servidor al confirmar. */
  accepts?: string[];
}

function world(opts: Options, inboundIntent = "pedido_nuevo") {
  const log: HistoryItem[] = [];
  const sent: string[] = [];
  const confirmed: string[] = [];
  const repo: BotRepo = {
    getConversation: async (phone) => ({ id: "c1", phone, clientId: "cl1", displayName: "Ana", humanTakeover: false }),
    history: async (_c, limit) => log.slice(-limit),
    inboundCounts: async () => ({ lastMinute: 1, lastDay: 1 }),
    config: async () => ({ agente_activo: true, horario_apertura: "00:00", horario_cierre: "23:59", negocio_nombre: "Deli", bot_orders_enabled: true }),
    menu: async () => [{ id: PID, name: "Muzzarella grande", description: null, price: 18000, category: "Pizzas" }],
    zones: async () => [],
    latestOrder: async () => null,
    setTakeover: async () => {},
    setMarketingOptIn: async () => 1,
    saveOutbound: async (_c, _w, body) => { sent.push(body); log.push({ direction: "out", body }); },
    saveTranscript: async () => {},
  };
  const ok = (data: Record<string, unknown>): OrderResponse => ({ ok: true, status: 200, data: { ok: true, ...data } });
  const orders: OrdersClient = {
    quote: async () => ok({
      lines: [{ name: "Muzzarella grande", qty: 1, price: 18000 }], subtotal: 18000, delivery_fee: 1500, total: 19500,
      resolved_address: "5000, Avenida Rivadavia, Caballito", points: 0, ...(opts.quoteMethods ? { payment_methods: opts.quoteMethods } : {}),
    }),
    confirm: async (body) => {
      confirmed.push(body.payment_method);
      if (opts.accepts && !opts.accepts.includes(body.payment_method)) {
        return { ok: false, kind: "api", status: 400, code: "payment_not_supported", error: "Esa forma de pago no está disponible.", paymentMethods: opts.accepts };
      }
      return ok({ order_code: "A-12", total: 19500 });
    },
    cancel: async () => ok({}),
    status: async () => ok({ found: false }),
  };
  let used = 0;
  const run: TurnDeps["run"] = async (_m, input) => {
    if ("response_format" in input) return { response: JSON.stringify({ intent: inboundIntent, confidence: 0.95 }) };
    const tools = (input.messages as { role: string }[]).filter((m) => m.role === "tool").length;
    if (tools < 1 && used++ === 0) return { tool_calls: [quoteCall] };
    return { response: "x" };
  };
  let n = 0;
  const deps: TurnDeps = { repo, run, transcribe: async () => null, send: async () => `o-${++n}`, appUrl: "https://dely.opsyn.app", orders, log: () => {} };
  let w = 0;
  const send = (text: string) => {
    log.push({ direction: "in", body: text });
    return processTurn({ phone: PHONE, text, wamids: [`w${++w}`], audios: [], receivedAt: 0 }, deps);
  };
  return { send, sent, confirmed };
}

describe("bot · medios de pago que informa el servidor", () => {
  it("dos medios: pregunta como siempre", async () => {
    const w = world({ quoteMethods: ["Mercado Pago", "Efectivo"] });
    await w.send("una muzza grande a Rivadavia 5000");
    assert.ok(w.sent[0]!.startsWith(QUOTE_MARKER));
    assert.ok(w.sent[0]!.endsWith(PAYMENT_QUESTION));
  });

  it("app vieja (sin el campo): pregunta como siempre", async () => {
    const w = world({});
    await w.send("una muzza grande a Rivadavia 5000");
    assert.ok(w.sent[0]!.endsWith(PAYMENT_QUESTION));
  });

  it("«efectivo» antes del primer resumen: no se vuelve a preguntar y el SÍ confirma", async () => {
    const w = world({ quoteMethods: ["Mercado Pago", "Efectivo"] }, "pedido_datos");
    await w.send("efectivo");
    assert.match(w.sent[0]!, /^Pago: Efectivo$/m);
    assert.ok(!w.sent[0]!.includes(PAYMENT_QUESTION));
    await w.send("sí");
    assert.deepEqual(w.confirmed, ["Efectivo"]);
  });

  it("un solo medio: no pregunta, lo muestra en el resumen y el SÍ confirma con ese", async () => {
    const w = world({ quoteMethods: ["Efectivo"], accepts: ["Efectivo"] });
    await w.send("una muzza grande a Rivadavia 5000");
    assert.ok(w.sent[0]!.startsWith(QUOTE_MARKER));
    assert.ok(!w.sent[0]!.includes(PAYMENT_QUESTION));
    assert.match(w.sent[0]!, /^Pago: Efectivo$/m);
    assert.match(w.sent[0]!, /Respondé SÍ para confirmar\.$/);
    await w.send("sí");
    assert.deepEqual(w.confirmed, ["Efectivo"]);
    assert.match(w.sent.at(-1)!, /^¡Listo! Tu pedido quedó confirmado/);
  });

  it("un solo medio y el cliente pidió el otro: aviso cuál hay y sigue con ese", async () => {
    const w = world({ quoteMethods: ["Efectivo"] });
    await w.send("una muzza grande a Rivadavia 5000, pago con mercado pago");
    const summary = w.sent[0]!;
    assert.ok(summary.startsWith(QUOTE_MARKER));
    assert.match(summary, /^Aviso: Mercado Pago no está disponible por ahora\. Podés pagar con Efectivo\.$/m);
    assert.match(summary, /^Pago: Efectivo$/m);
  });

  it("ningún medio: mensaje claro y sin resumen para confirmar", async () => {
    const w = world({ quoteMethods: [] });
    await w.send("una muzza grande a Rivadavia 5000");
    assert.equal(w.sent[0], NO_METHODS);
    assert.ok(!w.sent[0]!.startsWith(QUOTE_MARKER));
  });

  it("MP, SÍ, rechazo, «dale»: el rechazo vuelve el resumen con efectivo y el siguiente SÍ crea el pedido en efectivo", async () => {
    const w = world({ quoteMethods: ["Mercado Pago", "Efectivo"], accepts: ["Efectivo"] });
    await w.send("una muzza grande a Rivadavia 5000");
    await w.send("mercado pago");
    assert.match(w.sent.at(-1)!, /^Pago: Mercado Pago$/m);
    await w.send("sí");
    assert.deepEqual(w.confirmed, ["Mercado Pago"]);
    const retry = w.sent.at(-1)!;
    assert.ok(retry.startsWith(QUOTE_MARKER), "conserva el marcador para que el próximo SÍ confirme");
    assert.match(retry, /^Aviso: Mercado Pago no está disponible por ahora\. Podés pagar con Efectivo\.$/m);
    assert.equal(chosenPayment(retry), "Efectivo");
    await w.send("dale");
    assert.deepEqual(w.confirmed, ["Mercado Pago", "Efectivo"]);
    assert.match(w.sent.at(-1)!, /^¡Listo! Tu pedido quedó confirmado/);
  });
});

describe("bot · funciones de medios de pago", () => {
  const base = renderQuoteSummary({ lines: [{ name: "Muzza", qty: 1, price: 18000 }], subtotal: 18000, delivery_fee: 0, total: 18000, resolved_address: "5000, Avenida Rivadavia, Caballito", points: 0 }, "Rivadavia 5000")!;

  it("paymentMethodsOf ignora lo que el bot no acepta y distingue ausente de vacío", () => {
    assert.equal(paymentMethodsOf(undefined), null);
    assert.deepEqual(paymentMethodsOf([]), []);
    assert.deepEqual(paymentMethodsOf(["Tarjeta", "Efectivo"]), ["Efectivo"]);
  });

  it("requestedPayment solo devuelve un medio si nombró uno", () => {
    assert.equal(requestedPayment("pago con MP"), "Mercado Pago");
    assert.equal(requestedPayment("en efectivo"), "Efectivo");
    assert.equal(requestedPayment("efectivo o mercado pago"), null);
    assert.equal(requestedPayment("una muzza"), null);
  });

  it("sin el otro medio disponible el rechazo no cambia el resumen", () => {
    const final = summaryForOnlyMethod(base, "Mercado Pago", null)!;
    assert.equal(switchedAfterRejection(final, []), null);
    assert.equal(switchedAfterRejection(final, ["Mercado Pago"]), null);
    assert.equal(switchedAfterRejection(final, undefined), null);
  });
});

describe("bot · interruptores en get_business_info", () => {
  it("settingsFromConfig lee medios_pago y el default es todo activo", () => {
    assert.deepEqual(settingsFromConfig({}).paymentMethods, { efectivo: true, mercado_pago: true });
    assert.deepEqual(settingsFromConfig({ medios_pago: { efectivo: true, mercado_pago: false } }).paymentMethods, { efectivo: true, mercado_pago: false });
  });
});
