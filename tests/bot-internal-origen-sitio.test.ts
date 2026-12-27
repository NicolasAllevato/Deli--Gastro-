/** El origen «pedido del sitio» viaja en la cotización y queda en el borrador; solo admite el número del pedido web. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";

const { quoteSchema } = await import("../src/lib/bot-internal/schemas.ts");
const { parseDraft } = await import("../src/lib/agent/draft.ts");

const base = { conversationId: "c1", inboundWamid: "w1", items: [{ product_id: "11111111-1111-4111-8111-111111111111", qty: 1 }], fulfillment: "pickup" as const };

describe("origen del pedido del sitio", () => {
  it("la cotización acepta site_order con o sin número", () => {
    assert.ok(quoteSchema.safeParse({ ...base, site_order: {} }).success);
    assert.ok(quoteSchema.safeParse({ ...base, site_order: { number: 57 } }).success);
  });

  it("rechaza campos de más (el cliente no fija precios ni texto libre) y números inválidos", () => {
    assert.ok(!quoteSchema.safeParse({ ...base, site_order: { number: 57, total: 1 } }).success);
    assert.ok(!quoteSchema.safeParse({ ...base, site_order: { number: -1 } }).success);
    assert.ok(!quoteSchema.safeParse({ ...base, site_order: { number: "57" } }).success);
    assert.ok(!quoteSchema.safeParse({ ...base, site_order: "Pedido del sitio" }).success);
  });

  it("el borrador conserva el origen", () => {
    const draft = parseDraft({ draft: { items: [{ productId: "p", qty: 1 }], fulfillment: "pickup", fee: 0, subtotal: 100, minOrder: 0, origin: "Pedido del sitio #57", quotedByMessageId: "w1", quotedAt: "2026-12-26T00:00:00.000Z" } });
    assert.equal(draft?.origin, "Pedido del sitio #57");
  });
});
