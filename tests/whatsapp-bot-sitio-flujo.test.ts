/** Flujo del pedido del sitio sin modelo: preguntas, respuestas, cotización, aviso de envío, retiro y fallas. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { newOrderState, ORDER_REPLIES, QUOTE_MARKER, type OrderTurn } from "../workers/whatsapp-bot/src/orders/flow.ts";
import type { OrderFailure, OrdersClient, QuoteRequest } from "../workers/whatsapp-bot/src/orders/client.ts";
import { readSiteThread, runSiteTurn, SITE_FAILED, SITE_HANDOFF } from "../workers/whatsapp-bot/src/orders/site-flow.ts";
import { SITE_ASK_MARKER, SITE_REPEAT_MARKER } from "../workers/whatsapp-bot/src/orders/site-reply.ts";
import type { HistoryItem, ZoneInfo } from "../workers/whatsapp-bot/src/repo/types.ts";
import { groupOptionId, productId, REAL_MESSAGE } from "./helpers/site-fixture.ts";
import { world, type QuoteAnswer } from "./helpers/site-flow-world.ts";

const inb = (body: string): HistoryItem => ({ direction: "in", body });
const out = (body: string): HistoryItem => ({ direction: "out", body });
const BOMBAZO = "Bombazo Al Angulo (Gde Muzza + 6 Empa + Bebida)";
const SEVEN_ONLY = ["Pedido web", "¡Hola La Gambeta! Quisiera pedir:", "", "• 1 x Gaseosa chica, línea Seven Up — $4.000", "", "Total estimado: $4.000", "", "Entrega: Delivery", "Dirección: Thames 1234", "Pago: Mercado Pago", "Nombre: Ana"].join("\n");

describe("pedido nuevo del sitio", () => {
  it("el mensaje real: pregunta las dos dudas en un solo mensaje y no cotiza todavía", async () => {
    const w = world();
    const { result, t } = await w.run(REAL_MESSAGE, [inb(REAL_MESSAGE)]);
    assert.equal(result, "reply");
    assert.ok(t.state.fixedReply?.startsWith(SITE_ASK_MARKER));
    assert.match(t.state.fixedReply!, /^A\) Elegí 2 bebidas/m);
    assert.match(t.state.fixedReply!, /^B\) Para «Gaseosa chica, línea Seven Up»/m);
    assert.equal(w.quotes.length, 0);
    assert.equal(w.state.takeover, 0);
  });

  it("con todo resuelto cotiza con el nombre, la nota y el origen, y manda el resumen final con el pago del sitio", async () => {
    const w = world();
    const hist = [inb(REAL_MESSAGE), out(`${SITE_ASK_MARKER}\n\nA) ...`), inb("A 3 y 5, B 2")];
    const { result, t } = await w.run("A 3 y 5, B 2", hist);
    assert.equal(result, "reply");
    assert.equal(w.quotes.length, 1);
    const q = w.quotes[0]!;
    assert.equal(q.address, "Thames 1234 piso 3 depto B");
    assert.equal(q.customer_name, "CLIENTE PRUEBA");
    assert.equal(q.notes, "PRUEBA-NO HACER");
    assert.deepEqual(q.site_order, {});
    const promo = q.items.find((i) => i.product_id === productId(BOMBAZO))!;
    assert.equal(promo.qty, 1);
    assert.ok(promo.options!.some((o) => o.option_id === groupOptionId("Bebidas", "Pepsi (Lata)", 86) && o.qty === 1));
    assert.ok(q.items.some((i) => i.product_id === productId("Seven Up Zero Chica")));
    assert.ok(q.items.some((i) => i.product_id === productId("Faina")));
    assert.ok(t.state.fixedReply?.startsWith(QUOTE_MARKER));
    assert.match(t.state.fixedReply!, /^Pago: Efectivo$/m);
    assert.match(t.state.fixedReply!, /Respondé SÍ para confirmar/);
  });

  it("el piso y el depto del sitio («piso: 3, depto: B») llegan al servidor sin los dos puntos para que el resumen los muestre", async () => {
    const w = world();
    await w.run("A 3 y 5, B 2", [inb(REAL_MESSAGE), out(`${SITE_ASK_MARKER}\n\n...`), inb("A 3 y 5, B 2")]);
    assert.equal(w.quotes[0]?.address, "Thames 1234 piso 3 depto B");
  });

  it("el número del pedido web viaja como origen", async () => {
    const w = world();
    const text = SEVEN_ONLY.replace("Pedido web", "Pedido web #57");
    await w.run("1", [inb(text), out(`${SITE_ASK_MARKER}\n\n...`), inb("1")]);
    assert.deepEqual(w.quotes[0]?.site_order, { number: 57 });
  });

  it("sin pago en el pedido, el resumen pregunta cómo paga", async () => {
    const w = world();
    const text = SEVEN_ONLY.replace("Pago: Mercado Pago\n", "");
    const { t } = await w.run("1", [inb(text), out(`${SITE_ASK_MARKER}\n\n...`), inb("1")]);
    assert.match(t.state.fixedReply!, /¿Cómo vas a pagar/);
  });

  it("retiro en el local: cotiza sin dirección", async () => {
    const w = world();
    const text = ["Pedido web", "¡Hola La Gambeta! Quisiera pedir:", "", "• 1 x Fainá clásica — $2.000", "", "Total estimado: $2.000", "", "Entrega: Retiro en el local", "Pago: Mercado Pago", "Nombre: Ana"].join("\n");
    const { t } = await w.run(text, [inb(text)]);
    assert.equal(w.quotes[0]?.fulfillment, "pickup");
    assert.equal(w.quotes[0]?.address, undefined);
    assert.match(t.state.fixedReply!, /^Pago: Mercado Pago$/m);
  });

  it("un pedido nuevo del sitio reemplaza al anterior y sus preguntas", async () => {
    const w = world();
    const second = SEVEN_ONLY.replace("Gaseosa chica, línea Seven Up", "Fainá clásica");
    const { t } = await w.run(second, [inb(REAL_MESSAGE), out(`${SITE_ASK_MARKER}\n\nA) ...`), inb(second)]);
    assert.equal(w.quotes.length, 1);
    assert.deepEqual(w.quotes[0]!.items.map((i) => i.product_id), [productId("Faina")]);
    assert.ok(t.state.fixedReply?.startsWith(QUOTE_MARKER));
  });
});

describe("envío con cargo y fuera de alcance", () => {
  const zones: ZoneInfo[] = [{ name: "Cerca", fee: 0, minOrder: 0, radiusKm: 5 }, { name: "Lejos", fee: 2000, minOrder: 0, radiusKm: 8 }];
  const priced = (fee: number): QuoteAnswer => ({ ok: true, status: 200, data: { ok: true, lines: [{ name: "Seven Up Chica", qty: 1, price: 4000 }], subtotal: 4000, delivery_fee: fee, total: 4000 + fee, resolved_address: "Thames 1234", free_zone_available: fee > 0, payment_methods: ["Efectivo", "Mercado Pago"] } });

  it("a más de 5 km avisa el costo arriba del total y pide reconfirmar", async () => {
    const w = world({ zones, quotes: [priced(2000)] });
    const { t } = await w.run("1", [inb(SEVEN_ONLY), out(`${SITE_ASK_MARKER}\n\n...`), inb("1")]);
    const text = t.state.fixedReply!;
    assert.match(text, /Tu dirección queda a más de 5 km: el envío cuesta \$2\.000\. El total pasa de \$4\.000 a \$6\.000\./);
    assert.ok(text.indexOf("Tu dirección queda a más de 5 km") < text.indexOf("*Total:"));
    assert.ok(!text.includes("fuera de la zona de envío gratis"));
    assert.match(text, /Respondé SÍ para confirmar/);
  });

  it("el radio sin cargo sale de la configuración si no hay zonas", async () => {
    const w = world({ config: { radio_delivery_km: 3.5 }, quotes: [priced(1500)] });
    const { t } = await w.run("1", [inb(SEVEN_ONLY), out(`${SITE_ASK_MARKER}\n\n...`), inb("1")]);
    assert.match(t.state.fixedReply!, /a más de 3,5 km/);
  });

  it("sin cargo no hay aviso", async () => {
    const w = world({ zones, quotes: [priced(0)] });
    const { t } = await w.run("1", [inb(SEVEN_ONLY), out(`${SITE_ASK_MARKER}\n\n...`), inb("1")]);
    assert.ok(!/queda a más de/.test(t.state.fixedReply!));
  });

  it("fuera del alcance máximo lo dice y ofrece retirar; «retiro» arma el mismo pedido para retirar", async () => {
    const far: OrderFailure = { ok: false, kind: "api", status: 422, code: "out_of_zone", error: "Por ahora no llegamos a esa dirección: entregamos hasta 8 km del local." };
    const w = world({ quotes: [far] });
    const first = await w.run("1", [inb(SEVEN_ONLY), out(`${SITE_ASK_MARKER}\n\n...`), inb("1")]);
    assert.match(first.t.state.fixedReply!, /no llegamos a esa dirección[\s\S]*retirarlo en el local[\s\S]*Respondé RETIRO/);
    const second = await w.run("retiro", [inb(SEVEN_ONLY), out(`${SITE_ASK_MARKER}\n\n...`), inb("1"), out(first.t.state.fixedReply!), inb("retiro")]);
    assert.equal(second.result, "reply");
    assert.equal(w.quotes[1]?.fulfillment, "pickup");
    assert.ok(second.t.state.fixedReply?.startsWith(QUOTE_MARKER));
  });

  it("dirección sin altura: pide el número y con él cotiza", async () => {
    const w = world();
    const text = SEVEN_ONLY.replace("Gaseosa chica, línea Seven Up", "Fainá clásica").replace("Dirección: Thames 1234", "Dirección: Thames, piso 3");
    const first = await w.run(text, [inb(text)]);
    assert.ok(first.t.state.fixedReply?.startsWith(SITE_ASK_MARKER));
    assert.match(first.t.state.fixedReply!, /necesito la dirección completa/);
    assert.equal(w.quotes.length, 0);
    const second = await w.run("1234", [inb(text), out(first.t.state.fixedReply!), inb("1234")]);
    assert.equal(w.quotes[0]?.address, "Thames 1234 piso 3");
    assert.ok(second.t.state.fixedReply?.startsWith(QUOTE_MARKER));
  });
});

describe("respuestas que no se entienden y fallas", () => {
  const asked = `${SITE_ASK_MARKER}\n\nPara «Gaseosa chica, línea Seven Up»: 1) Seven Up Chica 2) Seven Up Zero Chica`;

  it("una pregunta o un cambio no es la respuesta: sigue el camino de siempre y el pedido espera", async () => {
    const w = world();
    for (const text of ["¿cuánto tarda?", "agregame una coca"]) {
      const { result } = await w.run(text, [inb(SEVEN_ONLY), out(asked), inb(text)]);
      assert.equal(result, "skip", text);
    }
    assert.equal(w.state.takeover, 0);
    const history = [inb(SEVEN_ONLY), out(asked), inb("¿cuánto tarda?"), out("Unos 40 minutos."), inb("2")];
    const again = await w.run("2", history);
    assert.ok(again.t.state.fixedReply?.startsWith(SITE_ASK_MARKER));
    const later = await w.run("2", [...history, out(again.t.state.fixedReply!), inb("2")]);
    assert.equal(later.result, "reply");
    assert.ok(later.t.state.fixedReply?.startsWith(QUOTE_MARKER));
  });

  it("si no se entiende, repite una vez más simple; si vuelve a fallar, deriva de verdad", async () => {
    const w = world();
    const first = await w.run("a ver el 9", [inb(SEVEN_ONLY), out(asked), inb("a ver el 9")]);
    assert.ok(first.t.state.fixedReply?.startsWith(SITE_REPEAT_MARKER));
    assert.equal(w.state.takeover, 0);
    const second = await w.run("eh, el 7", [inb(SEVEN_ONLY), out(asked), inb("a ver el 9"), out(first.t.state.fixedReply!), inb("eh, el 7")]);
    assert.equal(second.t.state.fixedReply, SITE_HANDOFF);
    assert.equal(second.t.state.handedOff, true);
    assert.equal(w.state.takeover, 1);
  });

  it("la cotización falla una vez: reintenta y sigue", async () => {
    const down: OrderFailure = { ok: false, kind: "network", status: 0, code: "network", error: "x" };
    const w = world({ quotes: [down] });
    const { t } = await w.run("1", [inb(SEVEN_ONLY), out(asked), inb("1")]);
    assert.equal(w.quotes.length, 2);
    assert.ok(t.state.fixedReply?.startsWith(QUOTE_MARKER));
    assert.equal(w.state.takeover, 0);
  });

  it("la cotización falla siempre: plantilla fija y derivación real, nunca texto del modelo", async () => {
    const down: OrderFailure = { ok: false, kind: "timeout", status: 0, code: "timeout", error: "x" };
    const w = world({ quotes: [down, down, down, down] });
    const { t } = await w.run("1", [inb(SEVEN_ONLY), out(asked), inb("1")]);
    assert.equal(t.state.fixedReply, SITE_FAILED);
    assert.equal(t.state.handedOff, true);
    assert.equal(w.state.takeover, 1);
  });

  it("un producto sin vínculo: pregunta por su nombre; NO cancela el pedido y SÍ sigue con el resto", async () => {
    const text = ["Pedido web", "¡Hola La Gambeta! Quisiera pedir:", "", "• 1 x Café pocillo cortado — $3.700", "• 1 x Fainá clásica — $2.000", "", "Entrega: Retiro en el local", "Pago: Efectivo", "Nombre: Ana"].join("\n");
    const w = world();
    const first = await w.run(text, [inb(text)]);
    assert.match(first.t.state.fixedReply!, /no tenemos «Café pocillo cortado»/i);
    const hist = [inb(text), out(first.t.state.fixedReply!)];
    const no = await w.run("no", [...hist, inb("no")]);
    assert.equal(no.t.state.fixedReply, ORDER_REPLIES.draftDropped);
    assert.equal(w.quotes.length, 0);
    const yes = await w.run("sí, seguí", [...hist, inb("sí, seguí")]);
    assert.deepEqual(w.quotes[0]!.items.map((i) => i.product_id), [productId("Faina")]);
    assert.match(yes.t.state.fixedReply!, /No lo trabajamos: Café pocillo cortado/);
  });
});

describe("hilo reconstruido del historial", () => {
  it("se cierra con el resumen, y un mensaje cualquiera después no es una respuesta", () => {
    const hist = [inb(SEVEN_ONLY), out(`${SITE_ASK_MARKER}\n\n...`), inb("1"), out(`${QUOTE_MARKER}:\n...`)];
    assert.equal(readSiteThread(hist), null);
    assert.equal(readSiteThread(hist.slice(0, 2))?.pending, "doubts");
  });

  it("un pedido del sitio sin preguntas abiertas no es un hilo en espera", () => {
    assert.equal(readSiteThread([inb(SEVEN_ONLY)])?.pending, null);
  });
});
