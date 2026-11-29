import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import {
  QUOTE_MARKER, PICKUP_LINE, isPickupSummary, renderFinalSummary, renderQuoteSummary, resolvePickup, newOrderState, type OrderTurn,
} from "../workers/whatsapp-bot/src/orders/flow.ts";
import { processTurn, type TurnDeps } from "../workers/whatsapp-bot/src/bot/turn.ts";
import type { OrdersClient, OrderResponse, QuoteRequest } from "../workers/whatsapp-bot/src/orders/client.ts";
import type { BotRepo, HistoryItem } from "../workers/whatsapp-bot/src/repo/types.ts";

const PHONE = "5491100000009";
const PID = "11111111-1111-4111-8111-111111111111";
const LINE = { name: "Muzzarella grande", qty: 1, price: 18000 };

const PICKUP_QUOTE = { lines: [LINE], subtotal: 18000, delivery_fee: 0, total: 18000, resolved_address: "", fulfillment: "pickup", points: 0 };
const DELIVERY_QUOTE = { lines: [LINE], subtotal: 18000, delivery_fee: 1500, total: 19500, resolved_address: "5000, Avenida Rivadavia, Caballito", points: 0 };
const PICKUP_FIRST = renderQuoteSummary(PICKUP_QUOTE, undefined, 25)!;
const DELIVERY_FIRST = renderQuoteSummary(DELIVERY_QUOTE, "Av Rivadavia 5000")!;

function world(final: string, opts: { history?: HistoryItem[]; toolCalls?: Array<{ name: string; arguments: unknown }> } = {}) {
  const log: HistoryItem[] = [...(opts.history ?? [])];
  const sent: string[] = [];
  const quotes: QuoteRequest[] = [];
  const calls: string[] = [];
  let takeovers = 0;
  const repo: BotRepo = {
    getConversation: async (phone) => ({ id: "c1", phone, clientId: "cl1", displayName: "Ana", humanTakeover: false }),
    history: async (_c, limit) => log.slice(-limit),
    inboundCounts: async () => ({ lastMinute: 1, lastDay: 1 }),
    config: async () => ({ agente_activo: true, horario_apertura: "00:00", horario_cierre: "23:59", negocio_nombre: "Deli", bot_orders_enabled: true }),
    menu: async () => [{ id: PID, name: "Muzzarella grande", description: null, price: 18000, category: "Pizzas" }],
    zones: async () => [],
    latestOrder: async () => null,
    setTakeover: async () => { takeovers++; },
    setMarketingOptIn: async () => 1,
    saveOutbound: async (_c, _w, body) => { sent.push(body); log.push({ direction: "out", body }); },
    saveTranscript: async () => {},
    lastOutboundAt: async () => null,
  };
  const ok = (data: Record<string, unknown>): OrderResponse => ({ ok: true, status: 200, data: { ok: true, ...data } });
  const orders: OrdersClient = {
    quote: async (body) => {
      calls.push("quote");
      quotes.push(body);
      return ok(body.fulfillment === "pickup" ? PICKUP_QUOTE : DELIVERY_QUOTE);
    },
    confirm: async () => { calls.push("confirm"); return ok({ order_code: "#A1B2C3D4", total: 18000, fulfillment: quotes.at(-1)?.fulfillment ?? "delivery" }); },
    cancel: async () => ok({}),
    status: async () => ok({ found: false }),
  };
  const toolCalls = opts.toolCalls ?? [];
  const run: TurnDeps["run"] = async (_m, input) => {
    if ("response_format" in input) return { response: JSON.stringify({ intent: "pedido_nuevo", confidence: 0.95 }) };
    const used = (input.messages as { role: string }[]).filter((m) => m.role === "tool").length;
    return used < toolCalls.length ? { tool_calls: [toolCalls[used]] } : { response: final };
  };
  let n = 0;
  const deps: TurnDeps = { repo, run, transcribe: async () => null, send: async () => `o-${++n}`, appUrl: "https://dely.opsyn.app", orders, log: () => {} };
  let w = 0;
  const send = (text: string) => {
    log.push({ direction: "in", body: text });
    return processTurn({ phone: PHONE, text, wamids: [`w${++w}`], audios: [], receivedAt: 0 }, deps);
  };
  return { send, sent, quotes, calls, takeovers: () => takeovers };
}

const quote = (args: Record<string, unknown>) => ({ name: "quote_order", arguments: { items: [{ product_id: PID, qty: 1 }], ...args } });

describe("retiro en el local: el bot arma el pedido de punta a punta", () => {
  it("ráfaga «hola» + «quiero una muzza» + «para retirar» → resumen de retiro sin pedir dirección; efectivo; SÍ crea el pedido", async () => {
    const w = world("x", { toolCalls: [quote({ fulfillment: "pickup" })] });
    await w.send("hola\nquiero una muzza grande\npara retirar");
    assert.equal(w.sent.length, 1);
    const summary = w.sent.at(-1)!;
    assert.ok(summary.includes(QUOTE_MARKER));
    assert.match(summary, /Para retirar en el local \(Paraguay 4402\)/);
    assert.match(summary, /Demora estimada: unos \d+ minutos/);
    assert.doesNotMatch(summary, /Envío:|Dirección:|direcci[oó]n completa/);
    assert.deepEqual(w.quotes[0], { conversationId: "c1", inboundWamid: "w1", items: [{ product_id: PID, qty: 1 }], fulfillment: "pickup" });
    assert.equal(w.takeovers(), 0, "ya no se deriva a una persona");

    await w.send("efectivo");
    assert.match(w.sent.at(-1)!, /^Pago: Efectivo$/m);
    assert.match(w.sent.at(-1)!, /Pagás en el local al retirar\. Respondé SÍ para confirmar\./);

    await w.send("sí");
    assert.deepEqual(w.calls, ["quote", "confirm"]);
    assert.match(w.sent.at(-1)!, /^¡Listo! Tu pedido quedó confirmado/);
    assert.match(w.sent.at(-1)!, /en efectivo al retirar/);
    assert.match(w.sent.at(-1)!, /Te esperamos en Paraguay 4402/);
    assert.doesNotMatch(w.sent.at(-1)!, /salga|🛵/);
  });

  it("red de seguridad: si el modelo omite la modalidad pero el cliente pidió retiro, se cotiza como retiro (aunque mande una dirección inventada)", async () => {
    const w = world("x", { toolCalls: [quote({ address: "retiro en el local" })] });
    await w.send("quiero una muzza grande, paso a buscar");
    assert.equal(w.quotes[0]!.fulfillment, "pickup");
    assert.equal(w.quotes[0]!.address, undefined);
    assert.ok(w.sent.at(-1)!.includes(PICKUP_LINE));
  });

  it("cambio de idea: de retiro a envío («mejor mandámelo a…») pide/usa la dirección y el resumen vuelve a ser de envío", async () => {
    const w = world("x", { history: [{ direction: "out", body: PICKUP_FIRST }], toolCalls: [quote({ address: "Av Rivadavia 5000" })] });
    await w.send("mejor mandámelo a Av Rivadavia 5000");
    assert.equal(w.quotes[0]!.fulfillment, undefined);
    assert.equal(w.quotes[0]!.address, "Av Rivadavia 5000");
    assert.match(w.sent.at(-1)!, /^Envío: \$1\.500$/m);
    assert.match(w.sent.at(-1)!, /^Dirección: /m);
    assert.ok(!w.sent.at(-1)!.includes(PICKUP_LINE));
  });

  it("de retiro a envío sin dirección: pregunta la dirección en vez de cotizar", async () => {
    const w = world("x", { history: [{ direction: "out", body: PICKUP_FIRST }], toolCalls: [quote({ fulfillment: "delivery" })] });
    await w.send("mejor mandámelo");
    assert.deepEqual(w.calls, []);
    assert.match(w.sent.at(-1)!, /dirección completa/);
  });

  it("cambio de idea: de envío a retiro («mejor lo paso a buscar»)", async () => {
    const w = world("x", { history: [{ direction: "out", body: DELIVERY_FIRST }], toolCalls: [quote({ address: "Av Rivadavia 5000" })] });
    await w.send("mejor lo paso a buscar");
    assert.equal(w.quotes[0]!.fulfillment, "pickup");
    assert.ok(w.sent.at(-1)!.includes(PICKUP_LINE));
    assert.doesNotMatch(w.sent.at(-1)!, /Envío:/);
  });

  it("sin dirección ni modalidad: pregunta si retira o se lo mandan", async () => {
    const w = world("x", { toolCalls: [quote({})] });
    await w.send("quiero una muzza grande");
    assert.deepEqual(w.calls, []);
    assert.match(w.sent.at(-1)!, /retirás en el local \(Paraguay 4402\) o te lo mandamos/);
  });

  it("editar un pedido de retiro («una más») sin repetir la modalidad sigue siendo retiro", () => {
    const t = { inboundText: "agregale una más", lastBotMessage: PICKUP_FIRST, state: newOrderState() } as unknown as OrderTurn;
    assert.equal(resolvePickup(t, { items: [] }), true);
    assert.equal(resolvePickup({ ...t, lastBotMessage: DELIVERY_FIRST } as OrderTurn, { items: [] }), false);
    assert.equal(resolvePickup(t, { items: [], address: "Av X 123" }), false);
    assert.equal(resolvePickup(t, { items: [], fulfillment: "delivery" }), false);
  });

  it("el resumen final de retiro conserva la marca y cambia la forma de pago", () => {
    const final = renderFinalSummary(PICKUP_FIRST, "Mercado Pago")!;
    assert.ok(final.includes(PICKUP_LINE));
    assert.match(final, /Te mando el link de pago\./);
  });
});
