import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import {
  parseQuoteArgs, runQuote, renderQuoteSummary, renderFinalSummary, switchPayment, pendingThread, pendingOperation, QUOTE_MARKER,
} from "../workers/whatsapp-bot/src/orders/flow.ts";
import { orderTools } from "../workers/whatsapp-bot/src/bot/tools.ts";
import type { OrdersClient, OrderResponse } from "../workers/whatsapp-bot/src/orders/client.ts";

const PID = "11111111-1111-4111-8111-111111111111";
const ITEMS = [{ product_id: PID, qty: 1 }];
const DATA = { lines: [{ name: "Muzzarella grande", qty: 1, price: 18000 }], subtotal: 18000, delivery_fee: 1500, total: 19500, resolved_address: "5000, Avenida Rivadavia, Caballito" };

describe("quote_order: productos pedidos que no están en la carta", () => {
  it("parseQuoteArgs acepta not_available y lo limpia", () => {
    const parsed = parseQuoteArgs({ items: ITEMS, address: "Rivadavia 5000", not_available: ["  sprite de litro y medio ", ""] });
    assert.deepEqual(parsed?.not_available, ["sprite de litro y medio"]);
    assert.equal(parseQuoteArgs({ items: ITEMS, address: "Rivadavia 5000" })?.not_available, undefined);
    assert.equal(parseQuoteArgs({ items: ITEMS, address: "Rivadavia 5000", not_available: [] })?.not_available, undefined);
  });

  it("parseQuoteArgs recorta a 60 caracteres y rechaza más de 5 y tipos raros", () => {
    const base = { items: ITEMS, address: "Rivadavia 5000" };
    assert.equal(parseQuoteArgs({ ...base, not_available: ["a", "b", "c", "d", "e", "f"] }), null);
    assert.deepEqual(parseQuoteArgs({ ...base, not_available: ["x".repeat(61)] })?.not_available, ["x".repeat(60)]);
    assert.equal(parseQuoteArgs({ ...base, not_available: "sprite" }), null);
    assert.equal(parseQuoteArgs({ ...base, not_available: [3] }), null);
  });

  it("el resumen suma la línea sin romper el marcador, antes de la Nota, en envío y en retiro", () => {
    const delivery = renderQuoteSummary({ ...DATA, notes: "sin cebolla" }, "Av Rivadavia 5000", null, undefined, ["sprite de litro y medio"])!;
    assert.ok(delivery.startsWith(QUOTE_MARKER));
    const lines = delivery.split("\n");
    assert.equal(lines.indexOf("No lo trabajamos: sprite de litro y medio") + 1, lines.indexOf("Nota: sin cebolla"));
    const pickup = renderQuoteSummary({ ...DATA, fulfillment: "pickup", delivery_fee: 0, total: 18000, notes: "x" }, undefined, 25, undefined, ["sprite", "fanta"])!;
    assert.match(pickup, /^No lo trabajamos: sprite, fanta$/m);
    assert.doesNotMatch(renderQuoteSummary(DATA, "Av Rivadavia 5000")!, /No lo trabajamos/);
  });

  it("el resumen final y el cambio de forma de pago conservan la línea", () => {
    const base = renderQuoteSummary(DATA, "Av Rivadavia 5000", null, undefined, ["sprite"])!;
    const cash = renderFinalSummary(base, "Efectivo")!;
    assert.match(cash, /^No lo trabajamos: sprite$/m);
    assert.match(switchPayment(cash, "Mercado Pago")!, /^No lo trabajamos: sprite$/m);
    assert.equal(pendingOperation(cash), "confirm");
    assert.equal(pendingThread([cash]).decisive, cash);
  });

  it("runQuote no manda not_available al servidor y el cliente ve el aviso en el resumen", async () => {
    const bodies: unknown[] = [];
    const ok = (data: Record<string, unknown>): OrderResponse => ({ ok: true, status: 200, data: { ok: true, ...data } });
    const client = { quote: async (b: unknown) => { bodies.push(b); return ok(DATA); } } as unknown as OrdersClient;
    const t = {
      client, repo: { menu: async () => [{ id: PID, name: "Muzzarella grande", description: null, price: 18000, category: "Pizzas" }] },
      conversation: { id: "c1", phone: "5491100000001", clientId: "cl1", displayName: null, humanTakeover: false },
      inboundWamid: "w", inboundText: "2 sprite de litro y medio y una muzzarella grande a Rivadavia 5000", hasAudio: false, lastBotMessage: null,
      appUrl: "https://x", hours: { open: "00:00", close: "23:59" }, state: { quoted: false, fixedReply: null },
    } as unknown as Parameters<typeof runQuote>[0];
    const out = (await runQuote(t, { items: ITEMS, address: "Rivadavia 5000", not_available: ["sprite de litro y medio"] })) as { ok: boolean };
    assert.equal(out.ok, true);
    assert.equal(JSON.stringify(bodies).includes("not_available"), false);
    assert.match(t.state.fixedReply ?? "", /^No lo trabajamos: sprite de litro y medio$/m);
    assert.ok((t.state.fixedReply ?? "").startsWith(QUOTE_MARKER));
  });

  it("la herramienta declara not_available (máx. 5 de 60) y la descripción pide avisar y deja ofrecer parecidos", () => {
    const tool = orderTools({ localAddress: "x" } as never).find((x) => x.name === "quote_order")!;
    const props = (tool.parameters as { properties: Record<string, { maxItems?: number; items?: { maxLength?: number }; description?: string }> }).properties;
    assert.equal(props.not_available.maxItems, 5);
    assert.equal(props.not_available.items?.maxLength, 60);
    assert.match(props.not_available.description ?? "", /obligatorio si alguno falta/);
    assert.match(tool.description, /Nunca lo omitas en silencio/);
    assert.match(tool.description, /Pepsi, Seven Up/);
  });
});
