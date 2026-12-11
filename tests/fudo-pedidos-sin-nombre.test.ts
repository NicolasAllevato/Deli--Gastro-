import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";

const { parseFudoSales, planSalesImport, saleCustomerName } = await import("../workers/fudo-gateway/src/sales.ts");
const { enrichOrders } = await import("../src/lib/orders-server.ts");

const rawSale = (attrs: Record<string, unknown> = {}, customerId: string | null = "77") => ({
  type: "Sale",
  id: "49951",
  attributes: { createdAt: "2026-12-09T20:00:00Z", total: 1000, saleType: "DELIVERY", saleState: "IN-COURSE", ...attrs },
  relationships: { customer: { data: customerId ? { id: customerId, type: "Customer" } : null }, items: { data: [] } },
});
const customer = { type: "Customer", id: "77", attributes: { name: "María Gómez", phone: "+54 9 11 5555-1234", address: '["Rivadavia","123","","CABA"]' } };

const base = { itemsBySale: new Map(), productsByFudoId: new Map(), clientsByFudoId: new Map(), clientsByPhone: new Map(), paymentNamesBySale: new Map() };
const existingRow = (over: Record<string, unknown> = {}) => ({
  id: "o1", fudo_order_id: 49951, channel: "fudo", status: "Recibidos", fudo_sale_state: "IN-COURSE",
  client_id: "anon1", fudo_source: "local", customer_name: null, delivery_address: null, ...over,
});

describe("cliente registrado de la venta de Fudo", () => {
  it("lee el Customer de included por la relación customer", () => {
    const [s] = parseFudoSales({ data: [rawSale()], included: [customer] });
    assert.equal(s.customer?.name, "María Gómez");
    assert.equal(s.customer?.phone, "+54 9 11 5555-1234");
    assert.equal(saleCustomerName(s), "María Gómez");
  });
  it("sin included queda null", () => {
    assert.equal(parseFudoSales({ data: [rawSale()] })[0].customer, null);
  });
  it("prioridad del nombre: anónimo, luego customerName, luego cliente", () => {
    const inc = [customer];
    const both = parseFudoSales({ data: [rawSale({ anonymousCustomer: { name: "Leo" }, customerName: "Otro" })], included: inc })[0];
    assert.equal(saleCustomerName(both), "Leo");
    const typed = parseFudoSales({ data: [rawSale({ customerName: "Otro" })], included: inc })[0];
    assert.equal(saleCustomerName(typed), "Otro");
  });
});

describe("planSalesImport: pedidos ya importados", () => {
  const sales = parseFudoSales({ data: [rawSale()], included: [customer] });

  it("completa nombre y dirección vacíos y re-vincula el anónimo", () => {
    const plan = planSalesImport({ ...base, sales, existing: [existingRow()], anonymousClientIds: new Set(["anon1"]) });
    assert.deepEqual(plan.detailFills, [{ id: "o1", customer_name: "María Gómez", delivery_address: "Rivadavia 123, CABA" }]);
    assert.equal(plan.anonRelinks.length, 1);
    assert.equal(plan.anonRelinks[0].customer_name, "María Gómez");
    assert.equal(plan.anonRelinks[0].to_client_id, null);
  });
  it("no pisa valores existentes", () => {
    const plan = planSalesImport({ ...base, sales, existing: [existingRow({ customer_name: "Ya estaba", delivery_address: "Calle 1", client_id: "real" })], anonymousClientIds: new Set(["anon1"]) });
    assert.deepEqual(plan.detailFills, []);
    assert.deepEqual(plan.anonRelinks, []);
  });
  it("manda al cliente real si Fudo lo identifica", () => {
    const plan = planSalesImport({ ...base, sales, existing: [existingRow()], anonymousClientIds: new Set(["anon1"]), clientsByFudoId: new Map([[77, "real1"]]) });
    assert.equal(plan.anonRelinks[0].to_client_id, "real1");
  });
  it("sin nombre en Fudo no hay cambios", () => {
    const empty = parseFudoSales({ data: [rawSale({}, null)] });
    const plan = planSalesImport({ ...base, sales: empty, existing: [existingRow({ client_id: "anon1" })], anonymousClientIds: new Set(["anon1"]) });
    assert.deepEqual(plan.detailFills, []);
    assert.deepEqual(plan.anonRelinks, []);
  });
  it("un insert usa nombre y dirección del cliente registrado", () => {
    const plan = planSalesImport({ ...base, sales, existing: [] });
    assert.equal(plan.inserts[0].customer_name, "María Gómez");
    assert.equal(plan.inserts[0].delivery_address, "Rivadavia 123, CABA");
  });
});

describe("enrichOrders con cliente anónimo", () => {
  const fakeDb = (clients: unknown[]) => ({ from: () => ({ select: () => ({ in: async () => ({ data: clients }) }) }) });
  const order = (over: Record<string, unknown>) => ({ id: "o1", client_id: "c1", status: "Recibidos", items_desc: "", total: 1, created_at: "x", ...over });

  it("prefiere customer_name sobre el nombre del cliente anónimo", async () => {
    const [o] = await enrichOrders(fakeDb([{ id: "c1", name: "Sin Nombre · Delivery", phone: null, is_anonymous: 1 }]) as never, [order({ customer_name: " María " })] as never);
    assert.equal(o.client_name, "María");
  });
  it("anónimo sin customer_name conserva el nombre del cliente", async () => {
    const [o] = await enrichOrders(fakeDb([{ id: "c1", name: "Sin Nombre · Delivery", phone: null, is_anonymous: 1 }]) as never, [order({ customer_name: "  " })] as never);
    assert.equal(o.client_name, "Sin Nombre · Delivery");
  });
  it("un cliente real manda sobre customer_name", async () => {
    const [o] = await enrichOrders(fakeDb([{ id: "c1", name: "Ana", phone: null, is_anonymous: 0 }]) as never, [order({ customer_name: "Otro" })] as never);
    assert.equal(o.client_name, "Ana");
  });
});
