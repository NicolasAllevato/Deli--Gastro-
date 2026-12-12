import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createDemoDb, setConfig, type DemoDb } from "./helpers/demo-db.ts";

const methods = await import("../src/lib/payments/methods.ts");
const { checkoutMethodRejection, loadAvailableMethods, loadPaymentMethodsSetting, readPaymentMethodsSettingStrict } = await import("../src/lib/payments/available-methods.ts");
const { paymentMethodsBodySchema } = await import("../src/lib/payments/methods-schema.ts");
const { confirmOrder, quoteOrder } = await import("../src/lib/agent/order-actions.ts");
const { handleMercadoPagoWebhook } = await import("../src/lib/payments/webhook.ts");
const { startOnlinePayment } = await import("../src/lib/payments/intents.ts");
const mp = await import("../src/lib/payments/mercadopago.ts");
const { SAMPLE_ADDRESSES } = await import("../src/lib/restaurant.ts");
const { staffAccessDenial } = await import("../src/lib/auth/staff-guard.ts");
import type { OrderActionDeps } from "../src/lib/agent/order-actions.ts";
import type { PaymentGateway } from "../src/lib/payments/gateway.ts";

const { availableMethods, readPaymentMethodsSetting, methodRejection, CHECKOUT_METHODS, NO_METHODS_MESSAGE } = methods;
const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

const gateway: PaymentGateway = {
  name: "mercadopago",
  createCheckout: async (i) => ({ preferenceId: "p", url: `https://mp.test/${i.intentId}` }),
  fetchPayment: async () => { throw new Error("no"); },
  findPayments: async () => [],
  refund: async () => undefined,
};
const withGateway = () => gateway;
const withoutGateway = () => null;

const on = { efectivo: true, mercado_pago: true };

describe("medios de pago · matriz de disponibles", () => {
  it("el portal solo ofrece Mercado Pago y Efectivo", () => {
    assert.deepEqual([...CHECKOUT_METHODS], ["Mercado Pago", "Efectivo"]);
  });

  it("combina interruptor y credenciales", () => {
    assert.deepEqual(availableMethods(on, true), ["Mercado Pago", "Efectivo"]);
    assert.deepEqual(availableMethods(on, false), ["Efectivo"]);
    assert.deepEqual(availableMethods({ efectivo: false, mercado_pago: true }, true), ["Mercado Pago"]);
    assert.deepEqual(availableMethods({ efectivo: false, mercado_pago: true }, false), []);
    assert.deepEqual(availableMethods({ efectivo: true, mercado_pago: false }, true), ["Efectivo"]);
    assert.deepEqual(availableMethods({ efectivo: false, mercado_pago: false }, true), []);
  });

  it("setting ausente o mal formado = todo activo", () => {
    for (const raw of [undefined, null, "", "{roto", 7, [], true, "[1]"]) {
      assert.deepEqual(readPaymentMethodsSetting(raw), on, JSON.stringify(raw));
    }
  });

  it("un campo ausente o que no es booleano cuenta como activo; solo false apaga", () => {
    assert.deepEqual(readPaymentMethodsSetting({ efectivo: false }), { efectivo: false, mercado_pago: true });
    assert.deepEqual(readPaymentMethodsSetting({ mercado_pago: "no" }), on);
    assert.deepEqual(readPaymentMethodsSetting({ efectivo: 0, mercado_pago: false }), { efectivo: true, mercado_pago: false });
    assert.deepEqual(readPaymentMethodsSetting('{"efectivo":false,"mercado_pago":false}'), { efectivo: false, mercado_pago: false });
  });

  it("el rechazo nombra lo que sí se puede usar", () => {
    assert.equal(methodRejection("Tarjeta", ["Efectivo"]), "Esa forma de pago no está disponible. Podés pagar con Efectivo.");
    assert.match(methodRejection("Efectivo", ["Mercado Pago"]) ?? "", /Podés pagar con Mercado Pago\./);
    assert.match(methodRejection("Tarjeta", ["Mercado Pago", "Efectivo"]) ?? "", /Mercado Pago o Efectivo/);
    assert.equal(methodRejection("Efectivo", ["Efectivo"]), null);
    assert.equal(methodRejection("Efectivo", []), NO_METHODS_MESSAGE);
  });
});

describe("medios de pago · validación en el servidor", () => {
  it("rechaza Tarjeta aunque todo esté activo, y un medio apagado", async () => {
    const demo = createDemoDb();
    assert.match((await checkoutMethodRejection(demo.db, "Tarjeta", withGateway)) ?? "", /Mercado Pago o Efectivo/);
    assert.equal(await checkoutMethodRejection(demo.db, "Efectivo", withGateway), null);
    assert.equal(await checkoutMethodRejection(demo.db, "Mercado Pago", withGateway), null);

    setConfig(demo.store, "medios_pago", { efectivo: true, mercado_pago: false });
    assert.match((await checkoutMethodRejection(demo.db, "Mercado Pago", withGateway)) ?? "", /Podés pagar con Efectivo\./);
    setConfig(demo.store, "medios_pago", { efectivo: false, mercado_pago: true });
    assert.match((await checkoutMethodRejection(demo.db, "Efectivo", withGateway)) ?? "", /Podés pagar con Mercado Pago\./);
  });

  it("Mercado Pago sin credenciales no se ofrece aunque esté activo", async () => {
    const demo = createDemoDb();
    assert.deepEqual(await loadAvailableMethods(demo.db, withoutGateway), ["Efectivo"]);
  });

  it("con los dos apagados no hay nada que usar", async () => {
    const demo = createDemoDb();
    setConfig(demo.store, "medios_pago", { efectivo: false, mercado_pago: false });
    assert.equal(await checkoutMethodRejection(demo.db, "Efectivo", withGateway), NO_METHODS_MESSAGE);
  });

  it("si falla la lectura del ajuste se asume todo activo", async () => {
    const broken = { from: () => { throw new Error("boom"); } } as never;
    assert.deepEqual(await loadAvailableMethods(broken, withGateway), ["Mercado Pago", "Efectivo"]);
  });

  it("si la base devuelve error (sin lanzar) la lectura estricta lanza y la tolerante asume todo activo", async () => {
    const failing = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: "boom" } }) }) }) }) } as never;
    await assert.rejects(readPaymentMethodsSettingStrict(failing), /boom/);
    assert.deepEqual(await loadPaymentMethodsSetting(failing), on);
    assert.deepEqual(await loadAvailableMethods(failing, withGateway), ["Mercado Pago", "Efectivo"]);
  });

  it("la lectura estricta devuelve lo guardado", async () => {
    const demo = createDemoDb();
    setConfig(demo.store, "medios_pago", { efectivo: false, mercado_pago: true });
    assert.deepEqual(await readPaymentMethodsSettingStrict(demo.db), { efectivo: false, mercado_pago: true });
  });

  it("la ruta del admin lee estricto, combina en el servidor y no escribe si la lectura falla", () => {
    const route = read("src/app/api/admin/mercadopago/medios/route.ts");
    assert.doesNotMatch(route, /loadPaymentMethodsSetting/);
    assert.match(route, /No se pudo leer el ajuste\./);
    const put = route.slice(route.indexOf("export async function PUT"));
    assert.ok(put.indexOf("readPaymentMethodsSettingStrict(") < put.indexOf("demoOrD1("));
    assert.match(put, /\.\.\.parsed\.data/);
  });

  it("la ruta del portal valida antes de abrir pagos o crear pedidos", () => {
    const src = read("src/app/api/client/orders/route.ts");
    const post = src.slice(src.indexOf("export async function POST"));
    const check = post.indexOf("checkoutMethodRejection(");
    assert.ok(check > 0);
    assert.ok(check < post.indexOf("startOnlinePayment("));
    assert.ok(check < post.indexOf("createDeliveryOrder("));
    assert.match(post, /payment_not_supported[\s\S]{0,40}status: 400/);
  });
});

const T0 = new Date("2026-10-20T15:00:00.000Z");
const NEAR = { label: "1234, Avenida Corrientes, San Nicolás, CABA", lat: -34.6037, lng: -58.3816 };

function newDemo(mutate?: (s: DemoDb["store"]) => void): DemoDb {
  return createDemoDb((s) => {
    setConfig(s, "horario_apertura", "00:00");
    setConfig(s, "horario_cierre", "23:59");
    s.wa_conversations.push({
      id: crypto.randomUUID(), client_phone: "5491155550101", contact_name: "Sofía", client_id: null, state: {},
      human_takeover: false, last_inbound_at: null, updated_at: T0.toISOString(), created_at: T0.toISOString(),
    });
    mutate?.(s);
  });
}

const deps = (demo: DemoDb, messageId: string): OrderActionDeps => ({
  db: demo.db, conversation: demo.store.wa_conversations[0] as never, messageId, dryRun: false,
  now: () => T0, geocode: async () => [NEAR], gateway: withGateway,
});
const draftOf = (demo: DemoDb) => (demo.store.wa_conversations[0]!.state as { draft?: unknown }).draft;

async function quoted(demo: DemoDb) {
  const id = String(demo.store.products.find((p) => p.name === "Hamburguesa Clásica")!.id);
  const out = await quoteOrder(deps(demo, "m1"), { items: [{ product_id: id, qty: 1 }], address: "Av. Corrientes 1234" });
  assert.equal("error" in out, false, JSON.stringify(out));
}

describe("medios de pago · confirmación del asistente y el bot", () => {
  it("Tarjeta y un medio apagado se rechazan con payment_not_supported y el borrador queda", async () => {
    const demo = newDemo();
    await quoted(demo);
    const before = demo.store.orders.length;
    const card = await confirmOrder(deps(demo, "m2"), { payment_method: "Tarjeta" });
    assert.equal((card as { code?: string }).code, "payment_not_supported");

    setConfig(demo.store, "medios_pago", { efectivo: false, mercado_pago: true });
    const cash = await confirmOrder(deps(demo, "m2"), { payment_method: "Efectivo" });
    assert.equal((cash as { code?: string }).code, "payment_not_supported");
    assert.match((cash as { error: string }).error, /Podés pagar con Mercado Pago/);
    assert.equal(demo.store.orders.length, before);
    assert.ok(draftOf(demo), "el borrador se conserva para elegir otro medio");
  });

  it("saldo a favor que cubre todo: el Worker manda Efectivo y se acepta aunque esté apagado, si queda otro medio", async () => {
    const demo = newDemo((s) => {
      s.clients[0]!.credit = 100_000;
      s.wa_conversations[0]!.client_id = s.clients[0]!.id;
      setConfig(s, "medios_pago", { efectivo: false, mercado_pago: true });
    });
    await quoted(demo);
    const before = demo.store.orders.length;
    const done = await confirmOrder(deps(demo, "m2"), { payment_method: "Efectivo" });
    assert.equal("error" in done, false, JSON.stringify(done));
    assert.equal(demo.store.orders.length, before + 1);
  });

  it("saldo a favor total no salta el interruptor cuando no hay ningún medio habilitado", async () => {
    const demo = newDemo((s) => {
      s.clients[0]!.credit = 100_000;
      s.wa_conversations[0]!.client_id = s.clients[0]!.id;
      setConfig(s, "medios_pago", { efectivo: false, mercado_pago: false });
    });
    await quoted(demo);
    const before = demo.store.orders.length;
    const out = await confirmOrder(deps(demo, "m2"), { payment_method: "Efectivo" });
    assert.deepEqual([(out as { code?: string }).code, (out as { error: string }).error], ["payment_not_supported", NO_METHODS_MESSAGE]);
    assert.equal(demo.store.orders.length, before);
  });

  it("el Worker muestra el mensaje del servidor y cae al texto fijo si no hay", () => {
    const flow = read("workers/whatsapp-bot/src/orders/flow.ts");
    assert.match(flow, /code === "payment_not_supported"\) return why \|\| ORDER_REPLIES\.mpOnly/);
  });
});

describe("medios de pago · bot de WhatsApp (handleBot)", () => {
  it("confirm con el medio apagado responde 400 payment_not_supported y nombra el que sí", async () => {
    const { callBot } = await import("./helpers/bot-call.ts");
    const demo = callBot.newDemo();
    await callBot.call(demo, "quote", callBot.quoteBody(demo));
    setConfig(demo.store, "medios_pago", { efectivo: false, mercado_pago: true });
    const res = await callBot.call(demo, "confirm", callBot.confirmBody({ payment_method: "Efectivo" }));
    assert.deepEqual([res.status, res.body.code], [400, "payment_not_supported"]);
    assert.match(String(res.body.error), /Mercado Pago/);
    assert.deepEqual(res.body.payment_methods, ["Mercado Pago"]);
    assert.ok(callBot.draftOf(demo));
  });

  it("con Mercado Pago apagado, el link ya abierto se recupera igual", async () => {
    const { callBot } = await import("./helpers/bot-call.ts");
    const demo = callBot.newDemo();
    await callBot.call(demo, "quote", callBot.quoteBody(demo));
    assert.equal((await callBot.call(demo, "confirm", callBot.confirmBody())).status, 200);
    delete (demo.store.wa_conversations[0]!.state as Record<string, unknown>).botIdem;
    setConfig(demo.store, "medios_pago", { efectivo: true, mercado_pago: false });
    const again = await callBot.call(demo, "confirm", callBot.confirmBody({ inboundWamid: "w3" }));
    assert.deepEqual([again.status, again.body.replayed, again.body.payment_url], [200, true, "https://pago.test/abc"]);
  });
});

describe("medios de pago · apagar Mercado Pago no frena pagos ya abiertos", () => {
  it("el webhook sigue creando el pedido de una intención abierta", async () => {
    const demo = createDemoDb();
    const started = await startOnlinePayment(demo.db, gateway, {
      clientId: String(demo.store.clients[0]!.id),
      items: [{ productId: String(demo.store.products.find((p) => p.name === "Hamburguesa Clásica")!.id), qty: 1 }],
      address: SAMPLE_ADDRESSES[0]!,
      paymentMethod: "Mercado Pago",
      channel: "web",
      actor: "cliente",
    });
    assert.ok(started.ok);
    const before = demo.store.orders.length;
    setConfig(demo.store, "medios_pago", { efectivo: true, mercado_pago: false });

    const { intentId, total } = started.value;
    const gw: PaymentGateway = { ...gateway, fetchPayment: async () => ({ id: 777, status: "approved", transaction_amount: total, currency_id: "ARS", external_reference: intentId }) };
    const now = 1_800_000_000;
    const requestId = "req-1";
    const v1 = mp.signManifest("whsec-test", mp.buildManifest({ dataId: "777", requestId, ts: String(now) }));
    const res = await handleMercadoPagoWebhook(demo.db, gw, {
      rawBody: JSON.stringify({ type: "payment", data: { id: "777" } }),
      signatureHeader: `ts=${now},v1=${v1}`,
      requestId, queryDataId: "777", queryType: "payment", secret: "whsec-test", nowSeconds: now,
    });
    assert.equal(res.body?.result, "order_created");
    assert.equal(demo.store.orders.length, before + 1);
  });

  it("el interruptor no vive en getGateway ni en las rutas de webhook, estado y reembolsos", () => {
    for (const file of ["src/lib/payments/gateway.ts", "src/lib/payments/webhook.ts", "src/lib/payments/refunds.ts", "src/app/api/client/payments/[id]/route.ts"]) {
      assert.doesNotMatch(read(file), /payments\/methods|available-methods|medios_pago|\.\/methods/, file);
    }
  });
});

describe("medios de pago · guardado del admin", () => {
  it("el cuerpo es estricto: dos booleanos y nada más", () => {
    for (const body of [{ efectivo: true, mercado_pago: false }, { efectivo: true }, { mercado_pago: false }]) {
      assert.equal(paymentMethodsBodySchema.safeParse(body).success, true, JSON.stringify(body));
    }
    for (const body of [{}, { efectivo: "si", mercado_pago: true }, { efectivo: true, mercado_pago: true, tarjeta: true }, { tarjeta: true }, null]) {
      assert.equal(paymentMethodsBodySchema.safeParse(body).success, false, JSON.stringify(body));
    }
  });

  it("la ruta es solo de rol admin, con rate limit, y /api/config no acepta la clave", () => {
    const route = read("src/app/api/admin/mercadopago/medios/route.ts");
    assert.match(route, /requireRole\("admin", req\)/);
    assert.match(route, /rateLimit\(/);
    assert.match(route, /paymentMethodsBodySchema\.safeParse/);
    assert.doesNotMatch(read("src/app/api/config/route.ts"), /medios_pago/);
  });

  it("gerente y cajero reciben 403; el dueño pasa", () => {
    const req = (method: string) => ({ url: "https://x.test/api/admin/mercadopago/medios", method });
    for (const staff_role of ["gerente", "cajero"]) {
      const meta = { staff_role };
      assert.ok(staffAccessDenial(meta, req("GET")), `${staff_role} GET`);
      assert.ok(staffAccessDenial(meta, req("PUT")), `${staff_role} PUT`);
    }
    assert.equal(staffAccessDenial({ staff_role: "admin" }, req("PUT")), null);
    assert.equal(staffAccessDenial({}, req("PUT")), null);
  });
});
