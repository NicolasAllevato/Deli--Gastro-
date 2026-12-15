import { describe, it } from "node:test";
import assert from "node:assert/strict";

const { parseFudoSales, parseFudoItem, planSalesImport, phoneKey, parseFudoAddress, mapSaleState } = await import(
  "../workers/fudo-gateway/src/sales.ts"
);

const rawSale = (over: Record<string, unknown> = {}, rel: Record<string, unknown> = {}) => ({
  type: "Sale",
  id: "500",
  attributes: {
    createdAt: "2026-11-04T00:13:30Z",
    total: 24990,
    saleType: "DELIVERY",
    saleState: "IN-COURSE",
    comment: null,
    customerName: "Leo",
    anonymousCustomer: { name: "Leo", phone: "+54 9 11 6832-9555", address: '["Av. Siempre Viva","742","","CABA"]' },
    ...over,
  },
  relationships: { customer: { data: null }, items: { data: [{ id: "9001", type: "Item" }, { id: "9002", type: "Item" }] }, ...rel },
});

describe("helpers de ventas de Fudo", () => {
  it("phoneKey se queda con los últimos 10 dígitos (iguala +54 9 11… con 11…)", () => {
    assert.equal(phoneKey("+54 9 11 6832-9555"), "1168329555");
    assert.equal(phoneKey("011 15 6832 9555"), "1568329555".slice(-10));
    assert.equal(phoneKey("1168329555"), "1168329555");
    assert.equal(phoneKey(null), null);
    assert.equal(phoneKey("123"), null);
  });

  it("parseFudoAddress arma la dirección del array JSON e ignora guiones y vacíos", () => {
    assert.equal(parseFudoAddress('["Av. Siempre Viva","742","","CABA"]'), "Av. Siempre Viva 742, CABA");
    assert.equal(parseFudoAddress('["-"]'), null);
    assert.equal(parseFudoAddress("Calle 1"), "Calle 1");
    assert.equal(parseFudoAddress(null), null);
  });

  it("mapSaleState traduce los estados de Fudo a los del tablero", () => {
    assert.equal(mapSaleState("PENDING"), "Recibidos");
    assert.equal(mapSaleState("IN-COURSE"), "Recibidos");
    assert.equal(mapSaleState("PAYMENT-PROCESS"), "En Preparación");
    assert.equal(mapSaleState("READY-TO-DELIVER"), "En Preparación");
    assert.equal(mapSaleState("DELIVERY-SENT"), "En Camino");
    assert.equal(mapSaleState("CLOSED"), "Finalizados");
    assert.equal(mapSaleState("CANCELED"), "Cancelado");
  });
});

describe("parseFudoSales / parseFudoItem", () => {
  it("lee la venta JSON:API con cliente anónimo e ítems", () => {
    const [s] = parseFudoSales({ data: [rawSale()] });
    assert.equal(s.id, 500);
    assert.equal(s.saleType, "DELIVERY");
    assert.equal(s.total, 24990);
    assert.deepEqual(s.itemIds, [9001, 9002]);
    assert.equal(s.customerId, null);
    assert.equal(s.anon?.phone, "+54 9 11 6832-9555");
  });

  it("lee el cliente registrado de la relación", () => {
    const [s] = parseFudoSales({ data: [rawSale({}, { customer: { data: { id: "77", type: "Customer" } } })] });
    assert.equal(s.customerId, 77);
  });

  it("parseFudoItem lee producto, cantidad, precio y cancelación", () => {
    const item = parseFudoItem({ data: { id: "9001", attributes: { quantity: 2, price: 5000, canceled: null, comment: "sin sal" }, relationships: { product: { data: { id: "104" } } } } });
    assert.deepEqual(item, { id: 9001, productId: 104, quantity: 2, price: 5000, canceled: false, comment: "sin sal" });
    assert.equal(parseFudoItem({ data: { id: "x" } }), null);
  });
});

const base = () => ({
  sales: parseFudoSales({ data: [rawSale()] }),
  itemsBySale: new Map([[500, [
    { id: 9001, productId: 104, quantity: 2, price: 10000, canceled: false, comment: null },
    { id: 9002, productId: 999, quantity: 1, price: 14990, canceled: false, comment: null },
  ]]]),
  productsByFudoId: new Map([[104, { id: "p-margarita", name: "Pizza Margarita" }]]),
  existing: [] as Array<{ id: string; fudo_order_id: number; channel: string; status: string; fudo_sale_state: string | null; client_id?: string | null; fudo_source?: string | null }>,
  clientsByFudoId: new Map<number, string>(),
  clientsByPhone: new Map<string, string>(),
  paymentNamesBySale: undefined as Map<number, string[]> | undefined,
});

describe("planSalesImport", () => {
  it("crea un pedido del canal fudo con ítems, descripción, dirección y estado", () => {
    const plan = planSalesImport(base());
    assert.equal(plan.inserts.length, 1);
    const o = plan.inserts[0];
    assert.equal(o.channel, "fudo");
    assert.equal(o.fudo_order_id, 500);
    assert.equal(o.status, "Recibidos");
    assert.equal(o.total, 24990);
    assert.equal(o.fudo_sale_type, "DELIVERY");
    assert.equal(o.items_desc, "2x Pizza Margarita · 1x Producto Fudo #999");
    assert.equal(o.delivery_address, "Av. Siempre Viva 742, CABA");
    assert.equal(o.client_id, null);
    // Sin catálogo de Fudo, el producto sin mapear conserva el id como nombre de respaldo.
    assert.deepEqual(o.lines.map(({ product_id, name, qty, unit_price, fudo_product_id }) => ({ product_id, name, qty, unit_price, fudo_product_id })), [
      { product_id: "p-margarita", name: "Pizza Margarita", qty: 2, unit_price: 5000, fudo_product_id: 104 },
      { product_id: null, name: "Producto Fudo #999", qty: 1, unit_price: 14990, fudo_product_id: 999 },
    ]);
  });

  it("ignora las ventas de salón (EAT-IN) y los ítems cancelados", () => {
    const input = base();
    input.sales = parseFudoSales({ data: [rawSale(), rawSale({ saleType: "EAT-IN" }, {})].map((s, i) => ({ ...s, id: String(500 + i) })) });
    input.itemsBySale.set(500, [{ id: 1, productId: 104, quantity: 1, price: 5000, canceled: true, comment: null }, { id: 2, productId: 104, quantity: 3, price: 5000, canceled: false, comment: null }]);
    const plan = planSalesImport(input);
    assert.equal(plan.inserts.length, 1);
    assert.equal(plan.inserts[0].items_desc, "3x Pizza Margarita");
  });

  it("vincula al cliente por id de Fudo y, si es anónimo, por teléfono", () => {
    const byId = base();
    byId.sales = parseFudoSales({ data: [rawSale({}, { customer: { data: { id: "77" } } })] });
    byId.clientsByFudoId.set(77, "c-77");
    assert.equal(planSalesImport(byId).inserts[0].client_id, "c-77");

    const byPhone = base();
    byPhone.clientsByPhone.set("1168329555", "c-tel");
    assert.equal(planSalesImport(byPhone).inserts[0].client_id, "c-tel");
  });

  it("no reimporta: actualiza solo si el estado de Fudo avanza", () => {
    const input = base();
    input.sales = parseFudoSales({ data: [rawSale({ saleState: "DELIVERY-SENT" })] });
    input.existing = [{ id: "o1", fudo_order_id: 500, channel: "fudo", status: "Recibidos", fudo_sale_state: "IN-COURSE" }];
    const plan = planSalesImport({ ...input, now: "2026-11-06T20:00:00Z" });
    assert.equal(plan.inserts.length, 0);
    assert.deepEqual(plan.updates, [{ id: "o1", status: "En Camino", fudo_sale_state: "DELIVERY-SENT", ready_at: "2026-11-06T20:00:00Z", picked_up_at: "2026-11-06T20:00:00Z" }]);
  });

  it("fecha el cierre al detectarlo y prefiere el que informa Fudo", () => {
    const now = "2026-11-06T20:00:00Z";
    const existing = [{ id: "o1", fudo_order_id: 500, channel: "fudo", status: "En Camino", fudo_sale_state: "DELIVERY-SENT" }];
    const plan = (attrs: Record<string, unknown>) =>
      planSalesImport({ ...base(), sales: parseFudoSales({ data: [rawSale({ saleState: "CLOSED", ...attrs })] }), existing, now }).updates[0];
    assert.equal(plan({}).delivered_at, now);
    assert.equal(plan({ closedAt: "2026-11-06T19:58:00Z" }).delivered_at, "2026-11-06T19:58:00Z");
    assert.equal(plan({}).ready_at, undefined);
  });

  it("una venta que entra ya cerrada no inventa la hora de cierre", () => {
    const input = base();
    input.sales = parseFudoSales({ data: [rawSale({ saleState: "CLOSED" })] });
    assert.equal(planSalesImport(input).inserts[0].delivered_at, null);
  });

  it("nunca retrocede lo que el admin ya movió en el tablero", () => {
    const input = base();
    input.sales = parseFudoSales({ data: [rawSale({ saleState: "IN-COURSE" })] });
    input.existing = [{ id: "o1", fudo_order_id: 500, channel: "fudo", status: "En Camino", fudo_sale_state: "IN-COURSE" }];
    assert.deepEqual(planSalesImport(input).updates, []);
  });

  it("una anulación en Fudo cancela el pedido, también si ya estaba finalizado (no suma como venta)", () => {
    const input = base();
    input.sales = parseFudoSales({ data: [rawSale({ saleState: "CANCELED" })] });
    input.existing = [{ id: "o1", fudo_order_id: 500, channel: "fudo", status: "En Preparación", fudo_sale_state: "IN-COURSE" }];
    assert.deepEqual(planSalesImport(input).updates, [{ id: "o1", status: "Cancelado", fudo_sale_state: "CANCELED" }]);
    input.existing[0].status = "Finalizados";
    input.existing[0].fudo_sale_state = "CLOSED";
    assert.deepEqual(planSalesImport(input).updates, [{ id: "o1", status: "Cancelado", fudo_sale_state: "CANCELED" }]);
    input.existing[0].status = "Cancelado";
    input.existing[0].fudo_sale_state = "CANCELED";
    assert.deepEqual(planSalesImport(input).updates, [], "ya anulado: sin cambios");
  });

  it("una venta cerrada sigue sin retroceder si Fudo no la anuló", () => {
    const input = base();
    input.sales = parseFudoSales({ data: [rawSale({ saleState: "IN-COURSE" })] });
    input.existing = [{ id: "o1", fudo_order_id: 500, channel: "fudo", status: "Finalizados", fudo_sale_state: "CLOSED" }];
    assert.deepEqual(planSalesImport(input).updates, [{ id: "o1", status: "Finalizados", fudo_sale_state: "IN-COURSE" }]);
  });

  it("no inserta ventas que la app creó en Fudo (orders.fudo_sale_id) pero sí actualiza el resto", () => {
    const input = base();
    input.sales = parseFudoSales({ data: [rawSale(), { ...rawSale(), id: "501" }] });
    const plan = planSalesImport({ ...input, ownSaleIds: new Set([500]) });
    assert.deepEqual(plan.inserts.map((i) => i.fudo_order_id), [501]);
  });

  it("no toca los pedidos que la app misma envió a Fudo (su estado lo maneja la app)", () => {
    const input = base();
    input.sales = parseFudoSales({ data: [rawSale({ saleState: "CLOSED" })] });
    input.existing = [{ id: "o1", fudo_order_id: 500, channel: "web", status: "Recibidos", fudo_sale_state: null }];
    const plan = planSalesImport(input);
    assert.equal(plan.inserts.length, 0);
    assert.equal(plan.updates.length, 0);
  });

  it("vincula pedidos ya importados sin cliente, sin pisar uno asignado", () => {
    const input = base();
    input.sales = parseFudoSales({
      data: [rawSale({}, { customer: { data: { id: "77" } } }), { ...rawSale({}, { customer: { data: { id: "77" } } }), id: "501" }, { ...rawSale(), id: "502" }],
    });
    input.clientsByFudoId.set(77, "c-77");
    input.existing = [
      { id: "o1", fudo_order_id: 500, channel: "fudo", status: "Recibidos", fudo_sale_state: "IN-COURSE", client_id: null },
      { id: "o2", fudo_order_id: 501, channel: "fudo", status: "Recibidos", fudo_sale_state: "IN-COURSE", client_id: "otro" },
      { id: "o3", fudo_order_id: 502, channel: "fudo", status: "Recibidos", fudo_sale_state: "IN-COURSE", client_id: null },
    ];
    assert.deepEqual(planSalesImport(input).relinks, [{ client_id: "c-77", orderIds: ["o1"] }]);
  });
});

describe("canal de venta de Fudo (medio de pago)", async () => {
  const { fudoSourceFromMethods, paymentMethodIds, parsePaymentMethods } = await import("../workers/fudo-gateway/src/sales.ts");

  it("deduce PedidosYa, Rappi y Morfy del nombre del medio; si no, local", () => {
    assert.equal(fudoSourceFromMethods(["Online Pedidos Ya"]), "pedidosya");
    assert.equal(fudoSourceFromMethods(["Efectivo Pedidos Ya"]), "pedidosya");
    assert.equal(fudoSourceFromMethods(["Pedidosya"]), "pedidosya");
    assert.equal(fudoSourceFromMethods(["Online Rappi"]), "rappi");
    assert.equal(fudoSourceFromMethods(["Morfy"]), "morfy");
    assert.equal(fudoSourceFromMethods(["Efectivo", "Mercado pago"]), "local");
    assert.equal(fudoSourceFromMethods([]), "local");
  });

  it("arma pago → medio y medio → nombre desde la respuesta de Fudo", () => {
    const included = [
      { type: "Payment", id: "50991", relationships: { paymentMethod: { data: { id: "8", type: "PaymentMethod" } } } },
      { type: "Item", id: "1", attributes: {} },
    ];
    assert.deepEqual([...paymentMethodIds(included)], [[50991, 8]]);
    assert.deepEqual([...parsePaymentMethods([{ id: "8", attributes: { name: "Online Pedidos Ya" } }])], [[8, "Online Pedidos Ya"]]);
  });

  it("guarda canal, nombre y medio al importar y los completa en pedidos viejos", () => {
    const input = base();
    input.sales = parseFudoSales({ data: [rawSale(), { ...rawSale(), id: "501" }] });
    input.paymentNamesBySale = new Map([[500, ["Online Rappi"]], [501, ["Efectivo"]]]);
    input.existing = [{ id: "o1", fudo_order_id: 501, channel: "fudo", status: "Recibidos", fudo_sale_state: "IN-COURSE", fudo_source: null }];
    const plan = planSalesImport(input);
    assert.equal(plan.inserts[0].fudo_source, "rappi");
    assert.equal(plan.inserts[0].fudo_payment, "Online Rappi");
    assert.equal(plan.enrich.length, 1);
    assert.equal(plan.enrich[0].fudo_source, "local");
  });
});

describe("cron de la pasarela: qué corre cada minuto", async () => {
  const { cronSchedule, QUICK_SALES_WINDOW_HOURS } = await import("../workers/fudo-gateway/src/cron-schedule.ts");

  it("minuto múltiplo de 5: ciclo completo (reintentos y ventana de 48 h)", () => {
    for (const m of [0, 5, 30, 55]) assert.equal(cronSchedule(m).full, true, `minuto ${m}`);
  });

  it("los demás minutos: solo ventas con ventana corta", () => {
    for (const m of [1, 2, 4, 7, 59]) {
      const c = cronSchedule(m);
      assert.equal(c.full, false);
      assert.equal(c.customers, false);
      assert.equal(c.catalog, false);
    }
    assert.ok(QUICK_SALES_WINDOW_HOURS > 0 && QUICK_SALES_WINDOW_HOURS < 48);
  });

  it("catálogo cada 15 y clientes en el minuto 0", () => {
    assert.deepEqual([0, 15, 30, 45].map((m) => cronSchedule(m).catalog), [true, true, true, true]);
    assert.equal(cronSchedule(5).catalog, false);
    assert.equal(cronSchedule(0).customers, true);
    assert.equal(cronSchedule(15).customers, false);
  });
});

describe("clientsByUnownedPhone", () => {
  it("solo incluye fichas sin cuenta web: un teléfono sin verificar no atribuye la venta a otra cuenta", async () => {
    const { clientsByUnownedPhone } = await import("../workers/fudo-gateway/src/sales.ts");
    const map = clientsByUnownedPhone([
      { id: "con-cuenta", phone: "11 5555-1234", user_id: "u-1" },
      { id: "sin-cuenta", phone: "+54 9 11 5555-1234", user_id: null },
      { id: "otro", phone: "11 4444-9999", user_id: null },
    ]);
    assert.equal(map.get("1155551234"), "sin-cuenta");
    assert.equal(map.get("1144449999"), "otro");
    const soloCuenta = clientsByUnownedPhone([{ id: "con-cuenta", phone: "11 5555-1234", user_id: "u-1" }]);
    assert.equal(soloCuenta.size, 0);
  });
});

describe("cuenta única: ventas nuevas de Fudo con teléfono verificado", () => {
  it("van a la cuenta verificada aunque traigan el cliente de una ficha de Fudo; sin cuenta verificada todo sigue igual", async () => {
    const { clientsByVerifiedPhone } = await import("../workers/fudo-gateway/src/sales.ts");
    const input = base();
    input.sales = parseFudoSales({ data: [rawSale({}, { customer: { data: { id: "77" } } })] });
    input.clientsByFudoId.set(77, "ficha-fudo");
    assert.equal(planSalesImport(input).inserts[0].client_id, "ficha-fudo");

    const verified = clientsByVerifiedPhone([{ id: "cuenta", phone: "+5491168329555", phone_digits: "1168329555" }]);
    assert.equal(planSalesImport({ ...input, clientsByVerifiedPhone: verified }).inserts[0].client_id, "cuenta");
  });

  it("las ventas ya guardadas con cliente no se reasignan", async () => {
    const { clientsByVerifiedPhone } = await import("../workers/fudo-gateway/src/sales.ts");
    const input = base();
    input.sales = parseFudoSales({ data: [rawSale({ saleState: "DELIVERY-SENT" })] });
    input.existing = [{ id: "o1", fudo_order_id: 500, channel: "fudo", status: "Recibidos", fudo_sale_state: "IN-COURSE", client_id: "ficha-fudo" }];
    const plan = planSalesImport({ ...input, now: "2026-11-06T20:00:00Z", clientsByVerifiedPhone: clientsByVerifiedPhone([{ id: "cuenta", phone: null, phone_digits: "1168329555" }]) });
    assert.ok(!plan.updates.some((u) => "client_id" in u));
  });
});
