import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { baseSummary, chosenPayment, newOrderState, QUOTE_MARKER, renderCashConfirmation, renderFinalSummary, renderPaymentMessage, runQuote, type OrderTurn } from "../workers/whatsapp-bot/src/orders/flow.ts";
import type { OrdersClient } from "../workers/whatsapp-bot/src/orders/client.ts";
import type { BotRepo, HistoryItem } from "../workers/whatsapp-bot/src/repo/types.ts";

const ID = "00000000-0000-4000-8000-000000000001";

function site(payment: string | null, total = 25000): string {
  return [
    "Pedido web #57",
    "¡Hola La Gambeta! Quisiera pedir:",
    "",
    "• 1 x Muzzarella (Entera) — $25.000",
    "",
    `Total estimado: $${total.toLocaleString("es-AR")}`,
    "",
    "Entrega: Delivery",
    "Dirección: Thames 1234",
    ...(payment ? [`Pago: ${payment}`] : []),
    "Nombre: Ana",
  ].join("\n");
}

function turnWith(inboundText: string, history: HistoryItem[] = []): OrderTurn {
  const client = {
    quote: async () => ({
      ok: true, status: 200,
      data: { ok: true, lines: [{ name: "Muzzarella grande", qty: 1, price: 25000 }], subtotal: 25000, delivery_fee: 1500, total: 26500, resolved_address: "Thames 1234" },
    }),
  } as unknown as OrdersClient;
  const repo = {
    menu: async () => [{ id: ID, name: "Muzzarella grande", description: null, price: 25000, category: "Pizzas" }],
    history: async () => history,
  } as unknown as BotRepo;
  return {
    client, repo, conversation: { id: "c1", phone: "5491100000001", clientId: null, displayName: "Ana", humanTakeover: false },
    inboundWamid: "w1", inboundText, hasAudio: false, lastBotMessage: null, appUrl: "https://x.test",
    hours: { open: "00:00", close: "23:59" }, state: newOrderState(),
  };
}

const ARGS = { items: [{ product_id: ID, qty: 1 }], fulfillment: "delivery", address: "Thames 1234" };
const inbound = (body: string): HistoryItem => ({ direction: "in", body });
const bot = (body: string): HistoryItem => ({ direction: "out", body });

describe("forma de pago del pedido del sitio en el resumen", () => {
  it("el pago del pedido va directo al resumen final (con el SÍ pendiente)", async () => {
    const t = turnWith(site("Efectivo"));
    await runQuote(t, ARGS);
    assert.match(t.state.fixedReply ?? "", /^Pago: Efectivo$/m);
    assert.match(t.state.fixedReply ?? "", /Respondé SÍ/);
  });

  it("sin pago en el pedido se sigue preguntando", async () => {
    const t = turnWith(site(null));
    await runQuote(t, ARGS);
    assert.match(t.state.fixedReply ?? "", /¿Cómo vas a pagar/);
  });

  it("si el bot preguntó algo antes, usa el pago del último pedido del sitio", async () => {
    const t = turnWith("coca", [inbound(site("Mercado Pago")), bot("¿Qué bebida preferís?"), inbound("coca")]);
    await runQuote(t, ARGS);
    assert.match(t.state.fixedReply ?? "", /^Pago: Mercado Pago$/m);
  });

  it("un pago explícito posterior gana sobre el del pedido", async () => {
    const hist = [inbound(site("Efectivo")), bot("¿Qué bebida preferís?"), inbound("mejor mercado pago"), bot("ok"), inbound("coca")];
    const t = turnWith("coca", hist);
    await runQuote(t, ARGS);
    assert.match(t.state.fixedReply ?? "", /^Pago: Mercado Pago$/m);
    const now = turnWith("efectivo", [inbound(site("Mercado Pago")), inbound("efectivo")]);
    await runQuote(now, ARGS);
    assert.match(now.state.fixedReply ?? "", /^Pago: Efectivo$/m);
  });

  it("un pedido del sitio nuevo sin pago no hereda el de uno anterior", async () => {
    const t = turnWith(site(null), [inbound(site("Efectivo")), inbound(site(null))]);
    await runQuote(t, ARGS);
    assert.match(t.state.fixedReply ?? "", /¿Cómo vas a pagar/);
  });

  it("un pedido del sitio ya cerrado no le pasa el pago ni el total al siguiente", async () => {
    for (const closed of [renderCashConfirmation("A12", 26500, null), renderPaymentMessage("https://mpago.la/x", 26500)]) {
      const t = turnWith("1 muzzarella grande a Thames 1234", [inbound(site("Mercado Pago", 22000)), bot("Resumen"), inbound("si"), bot(closed), inbound("1 muzzarella grande a Thames 1234")]);
      await runQuote(t, ARGS);
      assert.match(t.state.fixedReply ?? "", /¿Cómo vas a pagar/);
      assert.doesNotMatch(t.state.fixedReply ?? "", /cambiaron respecto del sitio/);
    }
  });

  it("solo mira los mensajes de la última hora", async () => {
    let since: Date | undefined;
    const t = turnWith("coca");
    t.repo.history = async (_id, _limit, from) => { since = from; return []; };
    await runQuote(t, ARGS);
    const minutes = (Date.now() - (since?.getTime() ?? 0)) / 60_000;
    assert.ok(minutes >= 59 && minutes <= 61, `desde hace ${minutes} min`);
  });
});

describe("aviso de precio cambiado respecto del sitio", () => {
  it("si el total del mensaje difiere del subtotal de productos, el resumen lo avisa", async () => {
    const t = turnWith(site("Efectivo", 22000));
    await runQuote(t, ARGS);
    const summary = t.state.fixedReply ?? "";
    assert.match(summary, /Los precios cambiaron respecto del sitio: antes \$22\.000 en productos\./);
    assert.ok(summary.startsWith(QUOTE_MARKER));
    assert.equal(chosenPayment(summary), "Efectivo");
  });

  it("no avisa si el cliente cambió el pedido después: el total es otro porque el pedido es otro", async () => {
    const first = inbound(site("Efectivo"));
    const two = turnWith("mejor que sean 2", [first, bot("Resumen de tu pedido\n..."), inbound("mejor que sean 2")]);
    await runQuote(two, { ...ARGS, items: [{ product_id: ID, qty: 2 }] });
    assert.doesNotMatch(two.state.fixedReply ?? "", /cambiaron respecto del sitio/);
    const later = turnWith("cambiame la dirección", [inbound(site("Efectivo", 22000)), bot("Resumen de tu pedido\n..."), inbound("cambiame la dirección")]);
    await runQuote(later, ARGS);
    assert.doesNotMatch(later.state.fixedReply ?? "", /cambiaron respecto del sitio/);
    const missing = turnWith(site("Efectivo", 30000));
    await runQuote(missing, { ...ARGS, not_available: ["Fainá"] });
    assert.doesNotMatch(missing.state.fixedReply ?? "", /cambiaron respecto del sitio/);
  });

  it("no rompe la lectura del resumen (pago pendiente, resumen final y vuelta atrás)", async () => {
    const t = turnWith(site(null, 22000));
    await runQuote(t, ARGS);
    const base = t.state.fixedReply ?? "";
    assert.match(base, /antes \$22\.000/);
    const final = renderFinalSummary(base, "Mercado Pago");
    assert.ok(final);
    assert.equal(chosenPayment(final), "Mercado Pago");
    assert.equal(baseSummary(final), base);
  });

  it("el envío no cuenta: total del sitio igual al subtotal no avisa nada", async () => {
    const t = turnWith(site("Efectivo", 25000));
    await runQuote(t, ARGS);
    assert.doesNotMatch(t.state.fixedReply ?? "", /cambiaron respecto del sitio/);
  });

  it("sin total en el mensaje no avisa nada", async () => {
    const t = turnWith("1 muzzarella grande a Thames 1234");
    await runQuote(t, ARGS);
    assert.doesNotMatch(t.state.fixedReply ?? "", /cambiaron respecto del sitio/);
  });
});
