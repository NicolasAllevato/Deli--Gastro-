import assert from "node:assert/strict";
import { test } from "node:test";
import { buildFudoOrder, externalIdFor, parseFudoWebhook, type OrderForFudo } from "../workers/fudo-gateway/src/payload.ts";

const ID = "2e551e6d-fbd5-453c-bf80-af44e5f766df";

function externalIdSent(channel: string | null): string {
  const order: OrderForFudo = {
    id: ID, channel, total: 9600, delivery_fee: 0, delivery_address: "Paraguay 3800", payment_method: "Efectivo", notes: null,
    client: { name: "Ana", phone: "+5491100000000" },
    items: [{ product_id: "p1", name: "Budín", qty: 1, unit_price: 9600 }],
  };
  const built = buildFudoOrder(order, { products: new Map([["p1", 70]]), payments: new Map([["Efectivo", 1]]) } as never);
  assert.ok(built.ok, JSON.stringify(built));
  return built.body.order.externalId;
}

test("el origen que ve el local en Fudo dice de qué canal viene el pedido", () => {
  assert.equal(externalIdSent("web"), `App Dely Web ${ID}`);
  assert.equal(externalIdSent("whatsapp"), `App Dely WhatsApp ${ID}`);
});

test("el webhook recupera el uuid del pedido desde el origen con etiqueta y desde el formato anterior", () => {
  for (const externalId of [externalIdFor({ id: ID, channel: "web" }), ID]) {
    const parsed = parseFudoWebhook({ name: "ORDER-CONFIRMED", resources: [{ type: "Order", id: 1606, externalId }] }, null);
    assert.equal(parsed.externalId, ID);
  }
});
