/** Canje de puntos atómico: se debita ANTES de crear el pedido, con clave única, y se devuelve si algo falla. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createDemoDb, type DemoDb } from "./helpers/demo-db.ts";

const { placeOrder, prepareDeliveryOrder, cancelOrderForClient } = await import("../src/lib/orders-create.ts");
const { startOnlinePayment, settlePayment } = await import("../src/lib/payments/intents.ts");
const { applyPointsDelta, awardPointsForOrder, refundRedeemedPoints } = await import("../src/lib/orders-server.ts");
const { SAMPLE_ADDRESSES } = await import("../src/lib/restaurant.ts");

import type { PaymentGateway } from "../src/lib/payments/gateway.ts";

const CASA = SAMPLE_ADDRESSES[0]!;
const client = (demo: DemoDb) => demo.store.clients[0]!; // Sofía: 180 puntos
const saldo = (demo: DemoDb) => Number(client(demo).total_points);
const productId = (demo: DemoDb, name: string) => String(demo.store.products.find((p) => p.name === name)!.id);

function input(demo: DemoDb, extra: Record<string, unknown> = {}) {
  return {
    clientId: String(client(demo).id),
    items: [{ productId: productId(demo, "Hamburguesa Clásica"), qty: 1 }],
    address: CASA,
    paymentMethod: "Efectivo" as const,
    channel: "web" as const,
    actor: "cliente",
    rewardId: "descuento", // 100 puntos
    ...extra,
  };
}

async function prepared(demo: DemoDb, extra: Record<string, unknown> = {}) {
  const p = await prepareDeliveryOrder(demo.db, input(demo, extra));
  assert.ok(p.ok, p.ok ? "" : p.message);
  return p.value;
}

const gateway = (): PaymentGateway => ({
  name: "mercadopago",
  async createCheckout(i) { return { preferenceId: `pref-${i.intentId}`, url: `https://mp.test/${i.intentId}` }; },
  async fetchPayment() { throw new Error("no"); },
  async findPayments() { return []; },
  async refund() {},
});

describe("placeOrder: canje de puntos", () => {
  it("dos pedidos simultáneos con el mismo saldo: solo uno recibe el premio, el otro falla con 409", async () => {
    const demo = createDemoDb();
    const a = await prepared(demo);
    const b = await prepared(demo);
    client(demo).total_points = 150; // alcanza para un canje de 100, no para dos
    const [ra, rb] = await Promise.all([placeOrder(demo.db, a), placeOrder(demo.db, b)]);
    const oks = [ra, rb].filter((r) => r.ok);
    const fails = [ra, rb].filter((r) => !r.ok);
    assert.equal(oks.length, 1);
    assert.equal(fails.length, 1);
    const f = fails[0]!;
    assert.ok(!f.ok);
    assert.equal(f.status, 409);
    assert.equal(f.code, "points_insufficient");
    assert.equal(saldo(demo), 50);
    assert.equal(demo.store.points_ledger.filter((l) => Number(l.delta) < 0).length, 1);
  });

  it("el débito lleva clave única y queda ligado al pedido", async () => {
    const demo = createDemoDb();
    const placed = await placeOrder(demo.db, await prepared(demo));
    assert.ok(placed.ok);
    const mov = demo.store.points_ledger.at(-1)!;
    assert.deepEqual([mov.idempotency_key, mov.order_id, mov.delta], [`orden:${placed.value.id}:puntos`, placed.value.id, -100]);
    assert.equal(saldo(demo), 80);
  });

  it("sin puntos suficientes no crea el pedido y reintegra el saldo a favor ya debitado", async () => {
    const demo = createDemoDb();
    client(demo).credit = 3000;
    const snapshot = await prepared(demo);
    assert.equal(snapshot.creditApplied, 3000);
    client(demo).total_points = 20;
    const before = demo.store.orders.length;
    const placed = await placeOrder(demo.db, snapshot);
    assert.ok(!placed.ok);
    assert.equal(placed.status, 409);
    assert.equal(placed.code, "points_insufficient");
    assert.equal(demo.store.orders.length, before);
    assert.equal(Number(client(demo).credit), 3000);
    assert.equal(saldo(demo), 20);
  });

  it("si falla la creación del pedido se reintegran los puntos", async () => {
    const demo = createDemoDb();
    const snapshot = await prepared(demo);
    const roto = {
      ...demo.db,
      from(table: string) {
        const builder = demo.db.from(table as never) as unknown as Record<string, unknown>;
        if (table !== "orders") return builder;
        return { ...builder, insert: () => ({ select: () => ({ single: async () => ({ data: null, error: { message: "disco lleno" } }) }) }) };
      },
    } as unknown as typeof demo.db;
    const placed = await placeOrder(roto, snapshot);
    assert.ok(!placed.ok);
    assert.equal(saldo(demo), 180);
  });

  it("cancelar devuelve los puntos aunque el débito haya quedado sin order_id (se encuentra por su clave)", async () => {
    const demo = createDemoDb();
    const placed = await placeOrder(demo.db, await prepared(demo));
    assert.ok(placed.ok);
    for (const l of demo.store.points_ledger) if (l.idempotency_key) l.order_id = null;
    const cancelled = await cancelOrderForClient(demo.db, placed.value.id, String(client(demo).id), "cliente");
    assert.ok(cancelled.ok);
    assert.equal(saldo(demo), 180);
    assert.equal(await refundRedeemedPoints(demo.db, placed.value.id), 0);
    assert.equal(saldo(demo), 180);
  });

  it("dos devoluciones simultáneas acreditan una sola vez", async () => {
    const demo = createDemoDb();
    const placed = await placeOrder(demo.db, await prepared(demo));
    assert.ok(placed.ok);
    const results = await Promise.all([refundRedeemedPoints(demo.db, placed.value.id), refundRedeemedPoints(demo.db, placed.value.id)]);
    assert.deepEqual(results.sort(), [0, 100]);
    assert.equal(saldo(demo), 180);
  });
});

describe("puntos: acreditación y nivel", () => {
  it("dos acreditaciones simultáneas del mismo pedido suman una sola vez (clave earn:<id>)", async () => {
    const demo = createDemoDb();
    const order = { id: crypto.randomUUID(), client_id: String(client(demo).id), total: 9100, items_desc: "1x X" };
    const [a, b] = await Promise.all([awardPointsForOrder(demo.db, order), awardPointsForOrder(demo.db, order)]);
    assert.deepEqual([a, b].sort((x, y) => x - y), [0, 45]);
    assert.equal(saldo(demo), 225);
    assert.equal(demo.store.points_ledger.at(-1)!.idempotency_key, `earn:${order.id}`);
  });

  it("applyPointsDelta no deja el saldo negativo y no mueve nada si el débito no alcanza", async () => {
    const demo = createDemoDb();
    const total = await applyPointsDelta(demo.db, String(client(demo).id), -500, "Canje", null);
    assert.equal(total, 180);
    assert.equal(saldo(demo), 180);
  });

  it("el nivel sale del saldo releído", async () => {
    const demo = createDemoDb();
    await applyPointsDelta(demo.db, String(client(demo).id), 400, "bonus", null);
    assert.equal(saldo(demo), 580);
    assert.equal(client(demo).tier, "Platino");
  });
});

describe("pago online con canje", () => {
  it("si los puntos ya no alcanzan al acreditarse el pago, se reembolsa en el momento y no se crea el pedido ni se reabre la intención", async () => {
    const demo = createDemoDb();
    const gw = gateway();
    const started = await startOnlinePayment(demo.db, gw, { ...input(demo), paymentMethod: "Mercado Pago" });
    assert.ok(started.ok);
    client(demo).total_points = 10; // se gastaron por otro lado
    const before = demo.store.orders.length;
    const settled = await settlePayment(demo.db, gw, started.value.intentId, {
      id: 99, status: "approved", currency_id: "ARS", external_reference: started.value.intentId, transaction_amount: started.value.total,
    } as never);
    assert.ok(settled.ok && settled.value.kind === "refunded_uncreated");
    assert.equal(demo.store.payment_intents[0]!.status, "refunded");
    assert.equal(demo.store.orders.length, before);
  });
});
