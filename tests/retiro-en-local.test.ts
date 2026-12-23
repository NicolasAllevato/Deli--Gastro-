import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createDemoDb, setConfig, type DemoDb } from "./helpers/demo-db.ts";

const { priceOrder, createDeliveryOrder } = await import("../src/lib/orders-create.ts");
const { SAMPLE_ADDRESSES } = await import("../src/lib/restaurant.ts");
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

  it("con el gateway conectado, el retiro no queda pending ni pide envío a Fudo; el delivery sí", async () => {
    const prev = { url: process.env.FUDO_GATEWAY_URL, secret: process.env.FUDO_GATEWAY_SECRET, fetch: globalThis.fetch };
    process.env.FUDO_GATEWAY_URL = "https://gw.test";
    process.env.FUDO_GATEWAY_SECRET = "s";
    const syncs: string[] = [];
    globalThis.fetch = (async (url: string) => (syncs.push(String(url)), new Response("{}"))) as never;
    try {
      const demo = createDemoDb();
      const base = { clientId: clientId(demo), items: [{ productId: productId(demo, "Hamburguesa Clásica"), qty: 1 }], paymentMethod: "Efectivo" as const, channel: "whatsapp" as const, actor: "bot" as const };
      const retiro = await createDeliveryOrder(demo.db, { ...base, address: null, fulfillment: "pickup", expectedTotal: 8500 });
      assert.ok(retiro.ok);
      assert.equal(retiro.value.fudo_sync_status, null);
      assert.deepEqual(syncs, []);
      const envio = await createDeliveryOrder(demo.db, { ...base, address: SAMPLE_ADDRESSES[0]!, expectedTotal: 9100 });
      assert.ok(envio.ok);
      assert.equal(envio.value.fudo_sync_status, "pending");
      assert.equal(syncs.length, 1);
    } finally {
      for (const [k, v] of [["FUDO_GATEWAY_URL", prev.url], ["FUDO_GATEWAY_SECRET", prev.secret]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      globalThis.fetch = prev.fetch;
    }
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
    const pickup = { courier_user_id: null, courier_name: null, channel: "whatsapp", delivery_address: null, fulfillment: "pickup", status: "En Preparación" };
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
      { id: "o1", total: 1000, channel: "web", delivery_fee: 0, delivery_address: null, fulfillment: "pickup", payment_method: null, notes: null, client: null, items: [{ product_id: "p", name: "Muzza", qty: 1, unit_price: 1000 }] },
      { products: new Map([["p", 7]]), payments: new Map() },
    );
    assert.ok(r.ok);
    assert.equal(r.body.order.type, "pickup");
    assert.equal(r.body.order.typeOptions, undefined);
    assert.equal(r.body.order.shippingCost, undefined);
  });
});

describe("retiro en el local: seguimiento y avisos al cliente", () => {
  it("«En Camino» se muestra como «Listo para retirar en Paraguay 4402», sin repartidor", async () => {
    const { pickupStepCopy, pickupSubtitle } = await import("../src/lib/fulfillment.ts");
    const camino = pickupStepCopy("En Camino", { label: "En camino", hint: "El repartidor salió hacia tu dirección" });
    assert.equal(camino.label, "Listo para retirar");
    assert.match(camino.hint, /Paraguay 4402/);
    assert.doesNotMatch(`${camino.label} ${camino.hint}`, /repartidor|camino/i);
    assert.equal(pickupStepCopy("Finalizados", { label: "Entregado", hint: "x" }).label, "Retirado");
    assert.equal(pickupStepCopy("Recibidos", { label: "Pedido recibido", hint: "h" }).label, "Pedido recibido");
    assert.match(pickupSubtitle("En Camino", 10)!, /Listo para retirar en Paraguay 4402/);
    assert.match(pickupSubtitle("En Preparación", 12)!, /Estará listo en unos 12 min/);
    assert.equal(pickupSubtitle("Cancelado", 5), null);
  });

  it("el bot, al consultar el estado de un retiro «en camino», dice que está listo para retirar", async () => {
    const { renderStatusReply } = await import("../workers/whatsapp-bot/src/bot/turn.ts");
    const base = { found: true, order_code: "#A1", status: "En Camino", courier: "Diego", minutes_since_order: 20 };
    const retiro = renderStatusReply({ ...base, fulfillment: "pickup" }, 30)!;
    assert.match(retiro, /listo para retirar en Paraguay 4402/);
    assert.doesNotMatch(retiro, /Diego|camino|🛵/);
    assert.match(renderStatusReply({ ...base, picked_up: true }, 30)!, /ya salió y va en camino/);
    assert.match(renderStatusReply(base, 30)!, /sale con el repartidor/);
  });
});
