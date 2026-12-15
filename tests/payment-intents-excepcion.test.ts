/** Si placeOrder lanza una excepción con el pago ya reclamado, la intención no queda aprobada sin pedido ni se duplica el pedido. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createDemoDb, type DemoDb } from "./helpers/demo-db.ts";

const { startOnlinePayment, settlePayment, expireDueIntents } = await import("../src/lib/payments/intents.ts");
const { SAMPLE_ADDRESSES } = await import("../src/lib/restaurant.ts");

import type { PaymentGateway } from "../src/lib/payments/gateway.ts";
import type { MpPayment } from "../src/lib/payments/mercadopago.ts";

const gateway: PaymentGateway = {
  name: "mercadopago",
  async createCheckout(i) { return { preferenceId: `pref-${i.intentId}`, url: `https://mp.test/${i.intentId}` }; },
  async fetchPayment() { throw new Error("no"); },
  async findPayments() { return []; },
  async refund() {},
};

const payment = (intentId: string, total: number): MpPayment => ({
  id: 4242, status: "approved", transaction_amount: total, currency_id: "ARS", external_reference: intentId,
} as MpPayment);

async function opened(demo: DemoDb) {
  const started = await startOnlinePayment(demo.db, gateway, {
    clientId: String(demo.store.clients[0]!.id),
    items: [{ productId: String(demo.store.products.find((p) => p.name === "Hamburguesa Clásica")!.id), qty: 1 }],
    address: SAMPLE_ADDRESSES[0]!,
    paymentMethod: "Mercado Pago",
    channel: "web",
    actor: "cliente",
  });
  assert.ok(started.ok);
  return started.value;
}

/** Base que lanza al insertar en `table`, antes (`after: false`) o después de que la fila quede guardada. */
function throwingOn(demo: DemoDb, table: string, after: boolean) {
  let armed = true;
  return {
    disarm: () => { armed = false; },
    db: {
      from(name: string) {
        const builder = demo.db.from(name as never) as unknown as Record<string, unknown>;
        if (name !== table) return builder;
        return new Proxy(builder, {
          get(target, prop) {
            const value = Reflect.get(target, prop) as unknown;
            if (prop !== "insert" || !armed) return typeof value === "function" ? value.bind(target) : value;
            return (...args: unknown[]) => {
              if (!after) throw new Error("caída de red");
              const real = (value as (...a: unknown[]) => PromiseLike<unknown>).apply(target, args);
              return { then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(real).then(() => { throw new Error("caída de red"); }).then(res, rej) };
            };
          },
        });
      },
    } as unknown as typeof demo.db,
  };
}

describe("settlePayment cuando placeOrder lanza", () => {
  it("antes de crear el pedido: la intención vuelve a pending, la excepción sube y el reintento crea un solo pedido", async () => {
    const demo = createDemoDb();
    const { intentId, total } = await opened(demo);
    const broken = throwingOn(demo, "orders", false);
    await assert.rejects(() => settlePayment(broken.db, gateway, intentId, payment(intentId, total)), /caída de red/);
    assert.equal(demo.store.payment_intents[0]!.status, "pending");
    assert.equal(demo.store.orders.filter((o) => o.id === intentId).length, 0);

    broken.disarm();
    const retry = await settlePayment(broken.db, gateway, intentId, payment(intentId, total));
    assert.ok(retry.ok && retry.value.kind === "order_created");
    assert.equal(demo.store.orders.filter((o) => o.id === intentId).length, 1);
    assert.equal(demo.store.payment_intents[0]!.status, "approved");
    assert.equal(demo.store.payment_intents[0]!.order_id, intentId);
  });

  it("después de insertar el pedido: no se duplica, la intención queda con su pedido y no se relanza", async () => {
    const demo = createDemoDb();
    const { intentId, total } = await opened(demo);
    const broken = throwingOn(demo, "order_items", true);
    const settled = await settlePayment(broken.db, gateway, intentId, payment(intentId, total));
    assert.ok(settled.ok && settled.value.kind === "order_created");
    assert.equal(demo.store.orders.filter((o) => o.id === intentId).length, 1);
    assert.equal(demo.store.payment_intents[0]!.status, "approved");
    assert.equal(demo.store.payment_intents[0]!.order_id, intentId);

    const again = await settlePayment(demo.db, gateway, intentId, payment(intentId, total));
    assert.ok(again.ok && again.value.kind === "already_settled");
    assert.equal(demo.store.orders.filter((o) => o.id === intentId).length, 1);
  });

  it("con canje de puntos y saldo, el reintento tras la excepción no debita dos veces", async () => {
    const demo = createDemoDb();
    demo.store.clients[0]!.credit = 1000;
    const started = await startOnlinePayment(demo.db, gateway, {
      clientId: String(demo.store.clients[0]!.id),
      items: [{ productId: String(demo.store.products.find((p) => p.name === "Hamburguesa Clásica")!.id), qty: 1 }],
      address: SAMPLE_ADDRESSES[0]!, paymentMethod: "Mercado Pago", channel: "web", actor: "cliente", rewardId: "descuento",
    });
    assert.ok(started.ok);
    const { intentId, total } = started.value;
    const broken = throwingOn(demo, "orders", false);
    await assert.rejects(() => settlePayment(broken.db, gateway, intentId, payment(intentId, total)), /caída de red/);
    broken.disarm();
    const retry = await settlePayment(broken.db, gateway, intentId, payment(intentId, total));
    assert.ok(retry.ok && retry.value.kind === "order_created");
    assert.equal(Number(demo.store.clients[0]!.total_points), 80);
    assert.equal(Number(demo.store.clients[0]!.credit), 0);
    assert.equal(demo.store.credit_ledger.filter((l) => Number(l.delta) < 0).length, 1);
    assert.equal(demo.store.points_ledger.filter((l) => Number(l.delta) < 0).length, 1);
  });
});

describe("pago online: reintentos tras un pedido no creado (saldo y puntos con id fijo)", () => {
  const withCreditAndReward = async (demo: DemoDb) => {
    demo.store.clients[0]!.credit = 1000;
    const started = await startOnlinePayment(demo.db, gateway, {
      clientId: String(demo.store.clients[0]!.id),
      items: [{ productId: String(demo.store.products.find((p) => p.name === "Hamburguesa Clásica")!.id), qty: 1 }],
      address: SAMPLE_ADDRESSES[0]!, paymentMethod: "Mercado Pago", channel: "web", actor: "cliente", rewardId: "descuento",
    });
    assert.ok(started.ok);
    return started.value;
  };
  const debits = (demo: DemoDb) => ({
    credit: demo.store.credit_ledger.filter((l) => Number(l.delta) < 0 && String(l.idempotency_key).endsWith(":credito")).length,
    points: demo.store.points_ledger.filter((l) => Number(l.delta) < 0 && String(l.idempotency_key).endsWith(":puntos")).length,
  });

  it("(a) saldo + puntos insuficientes con el pago ya cobrado: se reembolsa en el momento, vuelve el saldo y no se reabre la intención (B1)", async () => {
    const demo = createDemoDb();
    const refunds: string[] = [];
    const gw: PaymentGateway = { ...gateway, async refund(_id, key) { refunds.push(key); } };
    const { intentId, total } = await withCreditAndReward(demo);
    demo.store.clients[0]!.total_points = 10;
    const first = await settlePayment(demo.db, gw, intentId, payment(intentId, total));
    assert.ok(first.ok && first.value.kind === "refunded_uncreated");
    assert.deepEqual(refunds, [`refund-uncreated-${intentId}`]);
    assert.equal(Number(demo.store.clients[0]!.credit), 1000);
    assert.equal(demo.store.payment_intents[0]!.status, "refunded");
    assert.equal(demo.store.payment_intents[0]!.order_id, null);

    demo.store.clients[0]!.total_points = 180;
    const retry = await settlePayment(demo.db, gw, intentId, payment(intentId, total));
    assert.ok(retry.ok && retry.value.kind === "already_settled");
    assert.deepEqual(refunds.length, 1);
    assert.equal(demo.store.orders.some((o) => o.id === intentId), false);
    assert.equal(Number(demo.store.clients[0]!.credit), 1000);
    assert.deepEqual(debits(demo), { credit: 0, points: 0 });
  });

  it("(b) falla el INSERT del pedido y el reintento debita saldo y puntos una sola vez", async () => {
    const demo = createDemoDb();
    const { intentId, total } = await withCreditAndReward(demo);
    const roto = {
      from(table: string) {
        const builder = demo.db.from(table as never) as unknown as Record<string, unknown>;
        if (table !== "orders") return builder;
        return new Proxy(builder, {
          get(t, p) {
            const v = Reflect.get(t, p) as unknown;
            if (p !== "insert") return typeof v === "function" ? v.bind(t) : v;
            return () => ({ select: () => ({ single: async () => ({ data: null, error: { message: "disco lleno" } }) }) });
          },
        });
      },
    } as unknown as typeof demo.db;
    const first = await settlePayment(roto, gateway, intentId, payment(intentId, total));
    assert.ok(!first.ok);
    assert.equal(Number(demo.store.clients[0]!.credit), 1000);
    assert.equal(Number(demo.store.clients[0]!.total_points), 180);

    const retry = await settlePayment(demo.db, gateway, intentId, payment(intentId, total));
    assert.ok(retry.ok && retry.value.kind === "order_created");
    assert.equal(Number(demo.store.clients[0]!.credit), 0);
    assert.equal(Number(demo.store.clients[0]!.total_points), 80);
    assert.deepEqual(debits(demo), { credit: 1, points: 1 });
  });

  it("(c) excepción tras debitar y la intención vence: saldo y puntos vuelven una sola vez", async () => {
    const demo = createDemoDb();
    const { intentId, total } = await withCreditAndReward(demo);
    const broken = throwingOn(demo, "orders", false);
    await assert.rejects(() => settlePayment(broken.db, gateway, intentId, payment(intentId, total)), /caída de red/);
    assert.equal(Number(demo.store.clients[0]!.credit), 0);
    assert.equal(Number(demo.store.clients[0]!.total_points), 80);

    const later = new Date(Date.now() + 3 * 3_600_000);
    assert.equal(await expireDueIntents(demo.db, later), 1);
    assert.equal(Number(demo.store.clients[0]!.credit), 1000);
    assert.equal(Number(demo.store.clients[0]!.total_points), 180);
    assert.equal(await expireDueIntents(demo.db, later), 0);
    assert.equal(Number(demo.store.clients[0]!.credit), 1000);
  });

  it("(c2) pago tardío sobre una intención vencida sin pedido: se devuelve el pago y se reintegra lo debitado", async () => {
    const demo = createDemoDb();
    const { intentId, total } = await withCreditAndReward(demo);
    const broken = throwingOn(demo, "orders", false);
    await assert.rejects(() => settlePayment(broken.db, gateway, intentId, payment(intentId, total)), /caída de red/);
    demo.store.payment_intents[0]!.status = "cancelled";
    const late = await settlePayment(demo.db, gateway, intentId, payment(intentId, total));
    assert.ok(late.ok && late.value.kind === "refunded_late");
    assert.equal(Number(demo.store.clients[0]!.credit), 1000);
    assert.equal(Number(demo.store.clients[0]!.total_points), 180);
  });

  it("dos reversiones cruzadas (una lee el débito y escribe cuando la otra ya terminó) devuelven una sola vez", async () => {
    const { reverseUncreatedOrder } = await import("../src/lib/orders-create.ts");
    const demo = createDemoDb();
    const { intentId, total } = await withCreditAndReward(demo);
    const broken = throwingOn(demo, "orders", false);
    await assert.rejects(() => settlePayment(broken.db, gateway, intentId, payment(intentId, total)), /caída de red/);

    {
      const ledger = "credit_ledger";
      // La lenta frena justo antes de escribir su devolución, con el débito ya leído.
      let reached = () => {};
      let resume = () => {};
      const atWrite = new Promise<void>((resolve) => { reached = resolve; });
      const gate = new Promise<void>((resolve) => { resume = resolve; });
      const slow = {
        from: (table: string) => {
          const builder = demo.db.from(table as never) as never as Record<string, (...args: unknown[]) => unknown>;
          if (table !== ledger) return builder;
          return new Proxy(builder, {
            get: (target, prop: string) => prop !== "upsert"
              ? (typeof target[prop] === "function" ? target[prop]!.bind(target) : target[prop])
              : (...args: unknown[]) => ({
                  select: async () => {
                    reached();
                    await gate;
                    return await (target.upsert!(...args) as { select: () => Promise<unknown> }).select();
                  },
                }),
          });
        },
      } as never as typeof demo.db;
      const pending = reverseUncreatedOrder(slow, intentId);
      await Promise.race([atWrite, pending]);
      await reverseUncreatedOrder(demo.db, intentId);
      assert.equal(Number(demo.store.clients[0]!.credit), 1000);
      resume();
      await pending;
      assert.equal(Number(demo.store.clients[0]!.credit), 1000);
      assert.equal(Number(demo.store.clients[0]!.total_points), 180);
    }
  });

  it("nunca se reintegra si el pedido existe", async () => {
    const demo = createDemoDb();
    const { intentId, total } = await withCreditAndReward(demo);
    const broken = throwingOn(demo, "order_items", true);
    const settled = await settlePayment(broken.db, gateway, intentId, payment(intentId, total));
    assert.ok(settled.ok && settled.value.kind === "order_created");
    await expireDueIntents(demo.db, new Date(Date.now() + 3 * 3_600_000));
    assert.equal(Number(demo.store.clients[0]!.credit), 0);
    assert.equal(Number(demo.store.clients[0]!.total_points), 80);
  });

  it("defensa: un débito duplicado cuya devolución existe no se toma como éxito", async () => {
    const demo = createDemoDb();
    const { placeOrder } = await import("../src/lib/orders-create.ts");
    const { writeCredit, orderCreditKey, orderCreditRefundKey } = await import("../src/lib/credit-server.ts");
    const { intentId } = await withCreditAndReward(demo);
    const snapshot = demo.store.payment_intents[0]!.snapshot as never as Parameters<typeof placeOrder>[1];
    const clientId = String(demo.store.clients[0]!.id);
    await writeCredit(demo.db, { clientId, delta: -1000, motivo: "compra", idempotencyKey: orderCreditKey(intentId) });
    await writeCredit(demo.db, { clientId, delta: 1000, motivo: "devolucion", idempotencyKey: orderCreditRefundKey(intentId) });
    const placed = await placeOrder(demo.db, snapshot, "Recibidos", { orderId: intentId });
    assert.ok(!placed.ok);
    assert.equal(placed.status, 500);
    assert.equal(demo.store.orders.filter((o) => o.id === intentId).length, 0);
  });
});
