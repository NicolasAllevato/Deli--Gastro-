import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createDemoDb, setConfig, type DemoDb } from "./helpers/demo-db.ts";

const { priceOrder, createDeliveryOrder } = await import("../src/lib/orders-create.ts");
const { quoteSchema } = await import("../src/lib/bot-internal/schemas.ts");
const { parseDraft } = await import("../src/lib/agent/draft.ts");
const { isDeliveryOrder, needsAutoAssign } = await import("../src/lib/courier-assign.ts");
const { canAssignCourier } = await import("../src/lib/fudo/origin.ts");
const { buildSaleBody } = await import("../src/lib/data/fudo-sales.ts");
const { buildFudoOrder } = await import("../workers/fudo-gateway/src/payload.ts");

const productId = (demo: DemoDb, name: string): string => String(demo.store.products.find((p) => p.name === name)!.id);
const clientId = (demo: DemoDb): string => String(demo.store.clients[0]!.id);
const WAMID = { conversationId: "c1", inboundWamid: "w1" };
const ITEM = { product_id: "11111111-1111-4111-8111-111111111111", qty: 1 };

describe("retiro en el local: cotización y pedido", () => {
  it("priceOrder sin dirección: sin envío, sin zona y sin pedido mínimo", async () => {
    const demo = createDemoDb();
    const r = await priceOrder(demo.db, [{ productId: productId(demo, "Hamburguesa Clásica"), qty: 2 }], null);
    assert.ok(r.ok);
    assert.equal(r.value.subtotal, 17000);
    assert.equal(r.value.fee, 0);
    assert.equal(r.value.zone, null);
    assert.equal(r.value.minOrder, 0);
  });

  it("un retiro sí respeta la pausa del local", async () => {
    const demo = createDemoDb((s) => setConfig(s, "modo_pausa", true));
    const r = await priceOrder(demo.db, [{ productId: productId(demo, "Hamburguesa Clásica"), qty: 1 }], null);
    assert.ok(!r.ok);
    assert.equal(r.status, 409);
  });

  it("createDeliveryOrder con pickup: total = productos, sin dirección ni envío, modalidad guardada", async () => {
    const demo = createDemoDb();
    const r = await createDeliveryOrder(demo.db, {
      clientId: clientId(demo),
      items: [{ productId: productId(demo, "Hamburguesa Clásica"), qty: 1 }],
      address: null,
      fulfillment: "pickup",
      paymentMethod: "Efectivo",
      channel: "whatsapp",
      actor: "bot",
      expectedTotal: 8500,
    });
    assert.ok(r.ok);
    assert.equal(r.value.total, 8500);
    assert.equal(r.value.delivery_fee, 0);
    assert.equal(r.value.delivery_address, null);
    assert.equal(r.value.delivery_lat, null);
    assert.equal((r.value as { fulfillment?: string }).fulfillment, "pickup");
  });

  it("un envío no escribe la columna fulfillment (no depende de la migración 0028)", async () => {
    const demo = createDemoDb();
    const r = await createDeliveryOrder(demo.db, {
      clientId: clientId(demo),
      items: [{ productId: productId(demo, "Hamburguesa Clásica"), qty: 1 }],
      address: { address: "Av. Corrientes 1000", lat: -34.6037, lng: -58.3816 },
      paymentMethod: "Efectivo",
      channel: "whatsapp",
      actor: "bot",
    });
    assert.ok(r.ok);
    assert.equal("fulfillment" in r.value, false);
  });
});

describe("retiro en el local: validación del endpoint del bot", () => {
  it("pickup sin dirección es válido; el envío sin dirección no", () => {
    assert.ok(quoteSchema.safeParse({ ...WAMID, items: [ITEM], fulfillment: "pickup" }).success);
    assert.ok(!quoteSchema.safeParse({ ...WAMID, items: [ITEM] }).success);
    assert.ok(!quoteSchema.safeParse({ ...WAMID, items: [ITEM], fulfillment: "delivery" }).success);
    assert.ok(quoteSchema.safeParse({ ...WAMID, items: [ITEM], address: "Av Rivadavia 5000" }).success);
    assert.ok(!quoteSchema.safeParse({ ...WAMID, items: [ITEM], fulfillment: "mesa", address: "Av Rivadavia 5000" }).success);
  });

  it("el borrador de retiro no necesita dirección ni coordenadas; el de envío sí", () => {
    const base = { items: [{ productId: "p", qty: 1 }], fee: 0, subtotal: 100, minOrder: 0, quotedByMessageId: "w1", quotedAt: new Date().toISOString() };
    assert.ok(parseDraft({ draft: { ...base, fulfillment: "pickup" } }));
    assert.equal(parseDraft({ draft: base }), null);
    assert.ok(parseDraft({ draft: { ...base, address: "X 1", lat: 1, lng: 1 } }));
  });
});

describe("retiro en el local: nunca va a repartidores", () => {
  it("no es delivery, no recibe asignación automática ni manual", () => {
    const pickup = { courier_name: null, channel: "whatsapp", delivery_address: null, fulfillment: "pickup", status: "En Preparación" };
    assert.equal(isDeliveryOrder(pickup), false);
    assert.equal(needsAutoAssign("automatico", pickup), false);
    assert.equal(canAssignCourier(pickup), false);
    const delivery = { ...pickup, fulfillment: "delivery", delivery_address: "Av X 1" };
    assert.equal(needsAutoAssign("automatico", delivery), true);
    assert.equal(canAssignCourier(delivery), true);
  });
});

describe("retiro en el local: Fudo", () => {
  const lines = [{ name: "Muzza", qty: 1, unit_price_cents: 1000, fudo_product_id: 7 }];
  const order = { id: "o1", status: "Recibidos", total_cents: 1000, delivery_address: null, fulfillment: "pickup", payment_method: "Efectivo", notes: "sin sal", customer_name: null, client_name: "Ana", client_phone: "1" };

  it("la venta de un retiro va como take away, sin datos de delivery", () => {
    const r = buildSaleBody(order as never, lines as never);
    assert.ok(r.ok);
    assert.equal(r.body.delivery, null);
    assert.match(String(r.body.comment), /RETIRO EN EL LOCAL/);
  });

  it("el pedido por la API de órdenes va como pickup sin dirección ni envío", () => {
    const r = buildFudoOrder(
      { id: "o1", total: 1000, delivery_fee: 0, delivery_address: null, fulfillment: "pickup", payment_method: null, notes: null, client: null, items: [{ product_id: "p", name: "Muzza", qty: 1, unit_price: 1000 }] },
      { products: new Map([["p", 7]]), payments: new Map() },
    );
    assert.ok(r.ok);
    assert.equal(r.body.order.type, "pickup");
    assert.equal(r.body.order.typeOptions, undefined);
    assert.equal(r.body.order.shippingCost, undefined);
  });
});
