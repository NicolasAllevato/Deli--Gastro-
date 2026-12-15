/** B1: un pago ya cobrado cuyo pedido no se puede crear por saldo o puntos insuficientes se reembolsa en el momento. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createDemoDb, type DemoDb } from "./helpers/demo-db.ts";

const { startOnlinePayment, settlePayment } = await import("../src/lib/payments/intents.ts");
const { SAMPLE_ADDRESSES } = await import("../src/lib/restaurant.ts");
const { dePagoDevuelto } = await import("../src/lib/notificaciones/armado.ts");

import type { PaymentGateway } from "../src/lib/payments/gateway.ts";
import type { MpPayment } from "../src/lib/payments/mercadopago.ts";

function gateway(opts: { failRefunds?: number } = {}) {
  const refunds: Array<{ paymentId: string; key: string }> = [];
  let failures = opts.failRefunds ?? 0;
  const gw: PaymentGateway = {
    name: "mercadopago",
    async createCheckout(i) { return { preferenceId: `pref-${i.intentId}`, url: `https://mp.test/${i.intentId}` }; },
    async fetchPayment() { throw new Error("no"); },
    async findPayments() { return []; },
    async refund(paymentId, key) {
      if (failures > 0) { failures--; throw new Error("MP rechazó el reembolso"); }
      refunds.push({ paymentId, key });
    },
  };
  return { gw, refunds };
}

const payment = (intentId: string, total: number): MpPayment => ({
  id: 7001, status: "approved", transaction_amount: total, currency_id: "ARS", external_reference: intentId,
} as MpPayment);

/** Intención abierta con saldo a favor aplicado; después el saldo se gasta en otro lado y ya no alcanza. */
async function withSpentCredit(demo: DemoDb, gw: PaymentGateway) {
  demo.store.clients[0]!.credit = 1000;
  const started = await startOnlinePayment(demo.db, gw, {
    clientId: String(demo.store.clients[0]!.id),
    items: [{ productId: String(demo.store.products.find((p) => p.name === "Hamburguesa Clásica")!.id), qty: 1 }],
    address: SAMPLE_ADDRESSES[0]!, paymentMethod: "Mercado Pago", channel: "web", actor: "cliente",
  });
  assert.ok(started.ok);
  demo.store.clients[0]!.credit = 0;
  return started.value;
}
const intent = (demo: DemoDb) => demo.store.payment_intents[0]!;

describe("B1: pago cobrado sin pedido posible", () => {
  it("saldo a favor insuficiente: reembolsa en el momento, queda refunded y no se crea el pedido", async () => {
    const demo = createDemoDb();
    const { gw, refunds } = gateway();
    const { intentId, total } = await withSpentCredit(demo, gw);
    const before = demo.store.orders.length;
    const result = await settlePayment(demo.db, gw, intentId, payment(intentId, total));
    assert.ok(result.ok && result.value.kind === "refunded_uncreated");
    assert.deepEqual(refunds, [{ paymentId: "7001", key: `refund-uncreated-${intentId}` }]);
    assert.equal(intent(demo).status, "refunded");
    assert.equal(intent(demo).refund_error, null);
    assert.equal(demo.store.orders.length, before);
  });

  it("no se reabre a pending: un aviso repetido no devuelve ni crea nada", async () => {
    const demo = createDemoDb();
    const { gw, refunds } = gateway();
    const { intentId, total } = await withSpentCredit(demo, gw);
    await settlePayment(demo.db, gw, intentId, payment(intentId, total));
    demo.store.clients[0]!.credit = 1000;
    const again = await settlePayment(demo.db, gw, intentId, payment(intentId, total));
    assert.ok(again.ok && again.value.kind === "already_settled");
    assert.equal(refunds.length, 1);
    assert.equal(intent(demo).status, "refunded");
  });

  it("avisos simultáneos: un solo pedido imposible, la misma clave de reembolso y un solo estado final", async () => {
    const demo = createDemoDb();
    const { gw, refunds } = gateway();
    const { intentId, total } = await withSpentCredit(demo, gw);
    const results = await Promise.all([1, 2, 3].map(() => settlePayment(demo.db, gw, intentId, payment(intentId, total))));
    assert.ok(results.every((r) => r.ok));
    assert.ok(new Set(refunds.map((r) => r.key)).size <= 1);
    assert.equal(intent(demo).status, "refunded");
    assert.equal(demo.store.orders.some((o) => o.id === intentId), false);
  });

  it("si el reembolso falla, queda reintentable (approved + refund_error) y el aviso falla para que Mercado Pago reintente", async () => {
    const demo = createDemoDb();
    const { gw, refunds } = gateway({ failRefunds: 1 });
    const { intentId, total } = await withSpentCredit(demo, gw);
    const first = await settlePayment(demo.db, gw, intentId, payment(intentId, total));
    assert.ok(!first.ok && first.status === 502);
    assert.equal(intent(demo).status, "approved");
    assert.match(String(intent(demo).refund_error), /reembolso pendiente.*rechazó/);
    assert.equal(intent(demo).order_id, null);

    const retry = await settlePayment(demo.db, gw, intentId, payment(intentId, total));
    assert.ok(retry.ok && retry.value.kind === "refunded_uncreated");
    assert.deepEqual(refunds, [{ paymentId: "7001", key: `refund-uncreated-${intentId}` }]);
    assert.equal(intent(demo).status, "refunded");
    assert.equal(intent(demo).refund_error, null);
  });

  it("un pago normal (saldo suficiente) sigue creando el pedido", async () => {
    const demo = createDemoDb();
    const { gw } = gateway();
    demo.store.clients[0]!.credit = 1000;
    const started = await startOnlinePayment(demo.db, gw, {
      clientId: String(demo.store.clients[0]!.id),
      items: [{ productId: String(demo.store.products.find((p) => p.name === "Hamburguesa Clásica")!.id), qty: 1 }],
      address: SAMPLE_ADDRESSES[0]!, paymentMethod: "Mercado Pago", channel: "web", actor: "cliente",
    });
    assert.ok(started.ok);
    const result = await settlePayment(demo.db, gw, started.value.intentId, payment(started.value.intentId, started.value.total));
    assert.ok(result.ok && result.value.kind === "order_created");
  });
});

describe("aviso al local en la campana", () => {
  it("un pago devuelto y uno por devolver a mano se distinguen", () => {
    const hecho = dePagoDevuelto({ id: "i1", total: 9100, fecha: "2026-12-14T10:00:00Z", pendiente: false });
    assert.equal(hecho.tipo, "pago");
    assert.equal(hecho.id, "pago-i1");
    assert.match(hecho.titulo, /Pago devuelto/);
    assert.match(hecho.detalle, /9\.100.*reembolsó/);
    const pendiente = dePagoDevuelto({ id: "i2", total: 9100, fecha: "2026-12-14T10:00:00Z", pendiente: true });
    assert.match(pendiente.titulo, /a mano/);
    assert.match(pendiente.detalle, /Mercado Pago/);
  });
});
