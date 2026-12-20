/** Canje de puntos y consulta de saldo por WhatsApp: identidad, totales, débito único, reserva y devolución. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { setConfig, type DemoDb } from "./helpers/demo-db.ts";
import { callBot } from "./helpers/bot-call.ts";

const { cancelOrderForClient } = await import("../src/lib/orders-create.ts");
const { parseDraft } = await import("../src/lib/agent/draft.ts");
const CONV = "11111111-1111-4111-8111-111111111111";

const { newDemo, call, quoteBody, confirmBody, draftOf } = callBot;

const productId = (demo: DemoDb, name: string) => String(demo.store.products.find((p) => p.name === name)!.id);
const client = (demo: DemoDb) => demo.store.clients[0]!;
const points = (demo: DemoDb) => Number(client(demo).total_points);

/** Sofía (180 puntos): cuenta con teléfono verificado y conversación atada a su ficha, salvo lo que cada caso pise. */
function verified(overrides: { user_id?: string | null; phone_verified_at?: string | null; phone_digits?: string | null; linked?: boolean } = {}): DemoDb {
  const demo = newDemo();
  Object.assign(client(demo), { phone_verified_at: "2026-10-01T00:00:00.000Z", ...overrides });
  if (overrides.linked !== false) demo.store.wa_conversations[0]!.client_id = client(demo).id;
  // Los pedidos del seed que siguen abiertos toparían con el límite de pedidos en curso del bot.
  for (const o of demo.store.orders) if (o.client_id === client(demo).id && o.status !== "Cancelado") o.status = "Finalizados";
  return demo;
}

const burger = (demo: DemoDb) => productId(demo, "Hamburguesa Clásica");
const quote = (demo: DemoDb, extra: Record<string, unknown> = {}) => call(demo, "quote", quoteBody(demo, extra));
const confirm = (demo: DemoDb, extra: Record<string, unknown> = {}) => call(demo, "confirm", confirmBody({ payment_method: "Efectivo", ...extra }));

describe("identidad del canje", () => {
  it("sin ficha en la conversación: account_required y no guarda borrador", async () => {
    const demo = verified({ linked: false });
    const res = await quote(demo, { reward_id: "descuento" });
    assert.equal(res.status, 403);
    assert.equal(res.body.code, "account_required");
    assert.equal(draftOf(demo), undefined);
  });

  it("ficha sin cuenta (user_id null): account_required", async () => {
    const demo = verified({ user_id: null });
    assert.equal((await quote(demo, { reward_id: "descuento" })).body.code, "account_required");
  });

  it("teléfono sin verificar: account_required", async () => {
    const demo = verified({ phone_verified_at: null });
    assert.equal((await quote(demo, { reward_id: "descuento" })).body.code, "account_required");
  });

  it("el teléfono de la ficha no coincide con el de la conversación: account_required", async () => {
    const demo = verified({ phone_digits: "1166660000" });
    assert.equal((await quote(demo, { reward_id: "descuento" })).body.code, "account_required");
  });

  it("sin canje no se pide cuenta: cotiza igual", async () => {
    const demo = verified({ phone_verified_at: null });
    const res = await quote(demo);
    assert.equal(res.status, 200);
    assert.equal(res.body.reward, undefined);
  });

  it("al confirmar vuelve a validar: si se desvinculó, no crea nada y el borrador queda", async () => {
    const demo = verified();
    assert.equal((await quote(demo, { reward_id: "descuento" })).status, 200);
    client(demo).phone_verified_at = null;
    const before = demo.store.orders.length;
    const res = await confirm(demo);
    assert.equal(res.body.code, "account_required");
    assert.equal(demo.store.orders.length, before);
    assert.equal(points(demo), 180);
    assert.ok(draftOf(demo));
  });
});

describe("cotización con canje", () => {
  it("envío: el descuento va antes del envío y se guarda en el borrador", async () => {
    const demo = verified();
    const res = await quote(demo, { reward_id: "descuento" });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.reward, { id: "descuento", name: "10% de descuento", discount: 850, points_cost: 100 });
    assert.equal(res.body.total, 8500 - 850 + 600);
    const draft = draftOf(demo) as { rewardId?: string; rewardDiscount?: number };
    assert.deepEqual([draft.rewardId, draft.rewardDiscount], ["descuento", 850]);
  });

  it("retiro: sin envío", async () => {
    const demo = verified();
    const res = await quote(demo, { reward_id: "descuento", fulfillment: "pickup", address: undefined });
    assert.equal(res.body.total, 8500 - 850);
    assert.equal(res.body.delivery_fee, 0);
  });

  it("con saldo a favor: canje primero, saldo sobre lo que queda", async () => {
    const demo = verified();
    client(demo).credit = 1000;
    const res = await quote(demo, { reward_id: "descuento" });
    assert.equal(res.body.credit_applied, 1000);
    assert.equal(res.body.total, 8500 - 850 + 600 - 1000);
  });

  it("el saldo a favor se topa con lo que queda después del canje", async () => {
    const demo = verified();
    client(demo).credit = 50_000;
    const res = await quote(demo, { reward_id: "descuento", fulfillment: "pickup", address: undefined });
    assert.equal(res.body.credit_applied, 8500 - 850);
    assert.equal(res.body.total, 0);
  });

  it("puntos insuficientes: reward_invalid y sin borrador", async () => {
    const demo = verified();
    const res = await quote(demo, { reward_id: "postre" });
    assert.equal(res.status, 422);
    assert.equal(res.body.code, "reward_invalid");
    assert.match(String(res.body.error), /puntos/);
    assert.equal(draftOf(demo), undefined);
  });

  it("falta el producto de la recompensa: reward_invalid con texto para el cliente", async () => {
    const demo = verified();
    const res = await quote(demo, { reward_id: "bebida" });
    assert.equal(res.body.code, "reward_invalid");
    assert.match(String(res.body.error), /bebidas/i);
  });

  it("una cotización nueva sin reward_id quita el canje", async () => {
    const demo = verified();
    await quote(demo, { reward_id: "descuento" });
    const res = await quote(demo);
    assert.equal(res.body.reward, undefined);
    assert.equal((draftOf(demo) as { rewardId?: string }).rewardId, undefined);
  });
});

describe("confirmación con canje", () => {
  it("efectivo: pedido con el total rebajado, nota y puntos descontados una vez", async () => {
    const demo = verified();
    await quote(demo, { reward_id: "descuento" });
    const res = await confirm(demo);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.total, 8500 - 850 + 600);
    assert.equal(points(demo), 80);
    const order = demo.store.orders.at(-1)!;
    assert.match(String(order.notes), /Canje de puntos: 10% de descuento/);
    assert.equal(demo.store.points_ledger.filter((m) => m.delta === -100).length, 1);
  });

  it("retiro con efectivo", async () => {
    const demo = verified();
    await quote(demo, { reward_id: "descuento", fulfillment: "pickup", address: undefined });
    const res = await confirm(demo);
    assert.equal(res.body.total, 8500 - 850);
    assert.equal(points(demo), 80);
  });

  it("Mercado Pago: el link sale por el total rebajado y los puntos quedan reservados hasta el pago", async () => {
    const demo = verified();
    await quote(demo, { reward_id: "descuento" });
    const res = await confirm(demo, { payment_method: "Mercado Pago" });
    assert.equal(res.body.awaiting_payment, true);
    assert.equal(res.body.total, 8500 - 850 + 600);
    assert.equal(points(demo), 180, "todavía no se debitaron");
    const summary = await call(demo, "points", { conversationId: "11111111-1111-4111-8111-111111111111", inboundWamid: "w3" });
    assert.equal(summary.body.points, 80, "lo reservado no se puede gastar en otro canje");
  });

  it("al confirmar ya no alcanzan los puntos: reward_invalid con los números, sin pedido y sin borrador para repetir el error", async () => {
    const demo = verified();
    await quote(demo, { reward_id: "descuento" });
    client(demo).total_points = 50;
    const before = demo.store.orders.length;
    const res = await confirm(demo);
    assert.equal(res.body.code, "reward_invalid");
    assert.match(String(res.body.error), /tenés 50 disponibles y necesitás 100/);
    assert.equal(demo.store.orders.length, before);
    assert.equal(points(demo), 50);
    assert.equal(draftOf(demo), undefined);
    // Un segundo SÍ no repite el error: no hay nada cotizado.
    const again = await call(demo, "confirm", confirmBody({ payment_method: "Efectivo", inboundWamid: "w3" }));
    assert.equal(again.body.code, "no_draft");
  });

  it("un pago de Mercado Pago pendiente reserva puntos: se ve en points y en el error de saldo", async () => {
    const demo = verified();
    await quote(demo, { reward_id: "descuento" });
    await confirm(demo, { payment_method: "Mercado Pago" });
    const summary = await call(demo, "points", { conversationId: CONV, inboundWamid: "w3" });
    assert.equal(summary.body.points, 80);
    assert.equal(summary.body.reserved, 100);
    const { createDeliveryOrder } = await import("../src/lib/orders-create.ts");
    const out = await createDeliveryOrder(demo.db, {
      clientId: String(client(demo).id), items: [{ productId: burger(demo), qty: 1 }], address: { address: "x", lat: -34.6037, lng: -58.3816 },
      paymentMethod: "Efectivo", channel: "whatsapp", actor: "bot", rewardId: "descuento", rewardDetail: true,
    });
    assert.ok(!out.ok);
    assert.match(out.message, /tenés 80 disponibles \(otros 100 están reservados en un pago de Mercado Pago/);
    assert.equal(demo.store.payment_intents.filter((p) => p.status === "pending").length, 1, "no se cancela ninguna intención");
  });

  it("dos confirmaciones a la vez no canjean dos veces", async () => {
    const demo = verified();
    await quote(demo, { reward_id: "descuento" });
    const [a, b] = await Promise.all([
      call(demo, "confirm", confirmBody({ payment_method: "Efectivo", inboundWamid: "w2" })),
      call(demo, "confirm", confirmBody({ payment_method: "Efectivo", inboundWamid: "w3" })),
    ]);
    assert.equal([a, b].filter((r) => r.status === 200).length, 1, JSON.stringify([a.body, b.body]));
    assert.equal(demo.store.points_ledger.filter((m) => m.delta === -100).length, 1);
    assert.equal(points(demo), 80);
  });

  it("cancelar el pedido devuelve los puntos", async () => {
    const demo = verified();
    await quote(demo, { reward_id: "descuento" });
    await confirm(demo);
    assert.equal(points(demo), 80);
    const order = demo.store.orders.at(-1)!;
    const cancelled = await cancelOrderForClient(demo.db, String(order.id), String(client(demo).id), "cliente");
    assert.ok(cancelled.ok);
    assert.equal(points(demo), 180);
  });

  it("borrador viejo sin campos de canje: confirma como siempre", async () => {
    const demo = verified();
    await quote(demo);
    const draft = parseDraft(demo.store.wa_conversations[0]!.state);
    assert.ok(draft);
    assert.equal(draft.rewardId, undefined);
    const res = await confirm(demo);
    assert.equal(res.body.total, 9100);
    assert.equal(points(demo), 180);
  });
});

describe("total $0 cubierto solo por el canje", () => {
  it("pedido de $0 sin medio de pago, con nota verdadera y puntos descontados", async () => {
    const demo = verified();
    demo.store.products.find((p) => p.name === "Limonada con Menta")!.price = 1500;
    const body = { fulfillment: "pickup", address: undefined, reward_id: "bebida", items: [{ product_id: productId(demo, "Limonada con Menta"), qty: 1 }] };
    const q = await quote(demo, body);
    assert.equal(q.body.total, 0);
    const res = await confirm(demo);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const order = demo.store.orders.at(-1)!;
    assert.equal(order.payment_method, null);
    assert.equal(order.total, 0);
    assert.match(String(order.notes), /Pagado con canje de puntos/);
    assert.doesNotMatch(String(order.notes), /saldo a favor/);
    assert.equal(points(demo), 30);
  });

  it("con Mercado Pago elegido también se crea directo, sin link", async () => {
    const demo = verified();
    demo.store.products.find((p) => p.name === "Limonada con Menta")!.price = 1500;
    await quote(demo, { fulfillment: "pickup", address: undefined, reward_id: "bebida", items: [{ product_id: productId(demo, "Limonada con Menta"), qty: 1 }] });
    const res = await confirm(demo, { payment_method: "Mercado Pago" });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(typeof res.body.order_code === "string");
    assert.equal(demo.store.orders.at(-1)!.payment_method, null);
  });
});

describe("canal sin verificación (OpenWA)", () => {
  const body = { conversationId: CONV, inboundWamid: "w1" };
  const openwa = (demo: DemoDb) => setConfig(demo.store, "whatsapp_proveedor", "openwa");

  it("points, quote con canje: points_unavailable con texto propio; quote sin canje sigue igual", async () => {
    const demo = verified();
    openwa(demo);
    const p = await call(demo, "points", body);
    assert.equal(p.body.code, "points_unavailable");
    assert.match(String(p.body.error), /no está disponible en este canal/);
    assert.equal((await quote(demo, { reward_id: "descuento" })).body.code, "points_unavailable");
    assert.equal(draftOf(demo), undefined);
    assert.equal((await quote(demo)).status, 200);
  });

  it("confirm de un borrador cotizado por Meta: no canjea y no toca puntos", async () => {
    const demo = verified();
    assert.equal((await quote(demo, { reward_id: "descuento" })).status, 200);
    openwa(demo);
    const before = demo.store.orders.length;
    const res = await confirm(demo);
    assert.equal(res.body.code, "points_unavailable");
    assert.equal(demo.store.orders.length, before);
    assert.equal(points(demo), 180);
  });
});

describe("canje que no descuenta", () => {
  it("un descuento de $0 se rechaza: no se gastan puntos por nada", async () => {
    const demo = verified();
    demo.store.products.find((p) => p.name === "Limonada con Menta")!.price = 0;
    const res = await quote(demo, { reward_id: "bebida", items: [{ product_id: burger(demo), qty: 1 }, { product_id: productId(demo, "Limonada con Menta"), qty: 1 }] });
    assert.equal(res.body.code, "reward_invalid");
    assert.match(String(res.body.error), /no descuenta nada/);
    assert.equal(points(demo), 180);
  });
});

describe("operación points", () => {
  const body = { conversationId: "11111111-1111-4111-8111-111111111111", inboundWamid: "w1" };

  it("devuelve saldo, nivel y recompensas con si alcanzan", async () => {
    const demo = verified();
    const res = await call(demo, "points", body);
    assert.equal(res.status, 200);
    assert.equal(res.body.points, 180);
    assert.equal(res.body.tier, "Plata");
    const rewards = res.body.rewards as Array<{ id: string; points_cost: number; affordable: boolean; name: string; description: string }>;
    assert.deepEqual(rewards.map((r) => [r.id, r.points_cost, r.affordable]), [["postre", 200, false], ["bebida", 150, true], ["descuento", 100, true]]);
    assert.ok(rewards.every((r) => r.name && r.description));
  });

  it("sin cuenta habilitada: account_required y ningún dato", async () => {
    const demo = verified({ phone_verified_at: null });
    const res = await call(demo, "points", body);
    assert.equal(res.body.code, "account_required");
    assert.equal(res.body.points, undefined);
  });

  it("respeta la allowlist como status", async () => {
    const demo = verified();
    setConfig(demo.store, "bot_orders_allowlist", ["5491100000000"]);
    assert.equal((await call(demo, "points", body)).body.code, "orders_disabled");
  });

  it("rechaza campos de más", async () => {
    const demo = verified();
    assert.equal((await call(demo, "points", { ...body, clientId: "x" })).status, 400);
  });
});

describe("esquema", () => {
  it("reward_id solo acepta los ids de REWARDS; rewardId y otros campos siguen siendo 400", async () => {
    const demo = verified();
    for (const extra of [{ reward_id: "inventado" }, { rewardId: "descuento" }, { points: 9999 }, { clientId: "x" }]) {
      const res = await quote(demo, extra);
      assert.equal(res.status, 400, JSON.stringify(extra));
      assert.equal(res.body.code, "invalid_body");
    }
    assert.equal((await confirm(demo, { reward_id: "descuento" })).status, 400);
  });
});
