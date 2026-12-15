import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";

const { fudoSalePointsEligible, fudoSalePoints, fudoOrderSource, reversalAmount, earnPointsKey, earnReversalKey, POINTS_EXCLUDED_SOURCES } =
  await import("../src/lib/fudo/sale-points.ts");
const { parseFudoSales, planSalesImport, clientsByAttributableFudoId, instantMs } = await import("../workers/fudo-gateway/src/sales.ts");

const VERIFIED = "2026-12-10T12:00:00.000Z";
const account = { user_id: "u1", phone_verified_at: VERIFIED };
const order = (over: Record<string, unknown> = {}) => ({
  channel: "fudo", status: "Finalizados", total: 5000, created_at: "2026-12-12T20:00:00.000Z", fudo_source: "local", fudo_payment: "Efectivo", ...over,
});

describe("compuerta de puntos de ventas de Fudo", () => {
  it("cuenta verificada, venta posterior, Finalizados, total > 0 y origen del local: suma", () => {
    assert.equal(fudoSalePointsEligible(order(), account), true);
    assert.equal(fudoSalePointsEligible(order({ created_at: VERIFIED }), account), true);
  });

  it("sin cuenta (ficha suelta), sin verificar o sin ficha: no suma", () => {
    assert.equal(fudoSalePointsEligible(order(), { user_id: null, phone_verified_at: VERIFIED }), false);
    assert.equal(fudoSalePointsEligible(order(), { user_id: "u1", phone_verified_at: null }), false);
    assert.equal(fudoSalePointsEligible(order(), { user_id: "u1" }), false);
    assert.equal(fudoSalePointsEligible(order(), null), false);
  });

  it("una venta anterior a la verificación no suma", () => {
    assert.equal(fudoSalePointsEligible(order({ created_at: "2026-12-10T11:59:59.000Z" }), account), false);
  });

  it("solo canal fudo, estado Finalizados y total positivo", () => {
    assert.equal(fudoSalePointsEligible(order({ channel: "web" }), account), false);
    assert.equal(fudoSalePointsEligible(order({ status: "En Camino" }), account), false);
    assert.equal(fudoSalePointsEligible(order({ status: "Cancelado" }), account), false);
    assert.equal(fudoSalePointsEligible(order({ total: 0 }), account), false);
    assert.equal(fudoSalePointsEligible(order({ total: "abc" }), account), false);
  });

  it("PedidosYa, Rappi y Morfy no suman; el origen sale del medio de pago si falta; sin ninguno de los dos, no suma", () => {
    assert.deepEqual([...POINTS_EXCLUDED_SOURCES].sort(), ["morfy", "pedidosya", "rappi"]);
    for (const fudo_source of ["pedidosya", "rappi", "morfy"]) assert.equal(fudoSalePointsEligible(order({ fudo_source }), account), false);
    assert.equal(fudoSalePointsEligible(order({ fudo_source: null, fudo_payment: "Online Pedidos Ya" }), account), false);
    assert.equal(fudoSalePointsEligible(order({ fudo_source: null, fudo_payment: "Efectivo + Mercado pago" }), account), true);
    assert.equal(fudoSalePointsEligible(order({ fudo_source: null, fudo_payment: null }), account), false);
    assert.equal(fudoOrderSource({ fudo_source: null, fudo_payment: "Efectivo Rappi" }), "rappi");
  });

  it("fechas inválidas o sin zona horaria: sin zona se lee UTC; basura no suma", () => {
    assert.equal(instantMs("2026-12-10T12:00:00"), Date.parse("2026-12-10T12:00:00Z"));
    assert.equal(instantMs("2026-12-10 12:00:00"), Date.parse("2026-12-10T12:00:00Z"));
    assert.equal(instantMs("2026-12-10T09:00:00-03:00"), Date.parse("2026-12-10T12:00:00Z"));
    assert.equal(fudoSalePointsEligible(order({ created_at: "ayer" }), account), false);
    assert.equal(fudoSalePointsEligible(order(), { user_id: "u1", phone_verified_at: "mañana" }), false);
  });
});

describe("cuenta de puntos de una venta de Fudo", () => {
  const line = (over: Record<string, unknown> = {}) => ({ productId: "p1", price: 1000, qty: 1, productRate: null, categoryRate: 1, ...over });

  it("sin platos mapeados usa la tasa global sobre el total", () => {
    assert.equal(fudoSalePoints({ total: 5000, lines: [], globalRate: 0.5 }), 25);
    assert.equal(fudoSalePoints({ total: 5000, lines: [line({ productId: null })], globalRate: 0.5 }), 25);
  });

  it("una tasa o un precio inválidos (NaN) dan 0, no NaN", () => {
    assert.equal(fudoSalePoints({ total: 5000, lines: [], globalRate: Number.NaN }), 0);
    assert.equal(fudoSalePoints({ total: 5000, lines: [line({ price: Number.NaN })], globalRate: 0.5 }), 0);
  });

  it("con platos mapeados usa la tasa de producto o categoría, igual que el portal", () => {
    assert.equal(fudoSalePoints({ total: 3000, lines: [line({ qty: 2 }), line({ price: 1000, productRate: 2 })], globalRate: 0.5 }), 40);
  });

  it("un descuento no infla: si los platos suman más que lo cobrado, se achican en proporción", () => {
    // Platos $4000 a 1 punto cada $100 = 40; se cobró $2000 (50% de descuento) → 20.
    assert.equal(fudoSalePoints({ total: 2000, lines: [line({ price: 2000, qty: 2 })], globalRate: 0.5 }), 20);
  });

  it("el envío (línea sin plato mapeado) no suma ni infla", () => {
    const lines = [line({ price: 4000 }), line({ productId: null, price: 1000, categoryRate: null })];
    assert.equal(fudoSalePoints({ total: 5000, lines, globalRate: 0.5 }), 40);
  });

  it("nunca más que el total pagado a la tasa más alta", () => {
    const lines = [line({ price: 9000, categoryRate: 3 })];
    const points = fudoSalePoints({ total: 1000, lines, globalRate: 0.5 });
    assert.ok(points <= (1000 / 100) * 3, `${points}`);
  });

  it("total no positivo: 0", () => {
    assert.equal(fudoSalePoints({ total: 0, lines: [line()], globalRate: 1 }), 0);
  });

  it("la reversa nunca pasa del saldo ni de lo ganado", () => {
    assert.equal(reversalAmount(40, 100), 40);
    assert.equal(reversalAmount(40, 15), 15);
    assert.equal(reversalAmount(40, 0), 0);
    assert.equal(reversalAmount(40, -5), 0);
  });

  it("las claves son las de siempre", () => {
    assert.equal(earnPointsKey("o1"), "earn:o1");
    assert.equal(earnReversalKey("o1"), "earn-reversa:o1");
  });
});

const rawSale = (attrs: Record<string, unknown> = {}, customerId: string | null = "77") => ({
  type: "Sale",
  id: "49951",
  attributes: { createdAt: "2026-12-12T20:00:00Z", total: 1000, saleType: "DELIVERY", saleState: "IN-COURSE", ...attrs },
  relationships: { customer: { data: customerId ? { id: customerId, type: "Customer" } : null }, items: { data: [] } },
});
const customer = { type: "Customer", id: "77", attributes: { name: "María Gómez", phone: "+54 9 11 5555-1234", address: '["Rivadavia","123","","CABA"]' } };
const base = { itemsBySale: new Map(), productsByFudoId: new Map(), clientsByFudoId: new Map(), clientsByPhone: new Map(), paymentNamesBySale: new Map() };
const existingRow = (over: Record<string, unknown> = {}) => ({
  id: "o1", fudo_order_id: 49951, channel: "fudo", status: "Recibidos", fudo_sale_state: "IN-COURSE",
  client_id: null, fudo_source: "local", customer_name: "María", delivery_address: "Rivadavia 123", ...over,
});

describe("A4: contención de cuentas con fudo_customer_id ajeno", () => {
  it("clientsByAttributableFudoId: fichas sin cuenta y cuentas verificadas; una cuenta sin verificar queda afuera", () => {
    const clients = [
      { id: "ficha", fudo_customer_id: 1, user_id: null },
      { id: "cuenta-verificada", fudo_customer_id: 2, user_id: "u2" },
      { id: "cuenta-sin-verificar", fudo_customer_id: 3, user_id: "u3" },
      { id: "sin-fudo", fudo_customer_id: null, user_id: null },
    ];
    assert.deepEqual([...clientsByAttributableFudoId(clients, new Set(["cuenta-verificada"]))], [[1, "ficha"], [2, "cuenta-verificada"]]);
  });

  it("la venta de la cuenta excluida se importa igual, sin cliente (la sync le pone el anónimo) y sin duplicar nada por corrida", () => {
    const sales = parseFudoSales({ data: [rawSale()], included: [customer] });
    const attributable = clientsByAttributableFudoId([{ id: "cuenta", fudo_customer_id: 77, user_id: "u" }], new Set());
    const plan = planSalesImport({ ...base, sales, existing: [], clientsByFudoId: attributable });
    assert.equal(plan.inserts.length, 1);
    assert.equal(plan.inserts[0]!.client_id, null);
    assert.equal(plan.inserts[0]!.customer_name, "María Gómez");
    const again = planSalesImport({ ...base, sales, existing: [existingRow({ client_id: "anon1" })], clientsByFudoId: attributable, anonymousClientIds: new Set(["anon1"]) });
    assert.deepEqual(again.relinks, []);
    assert.deepEqual(again.anonRelinks, []);
  });

  it("planDetailFill no re-vincula un anónimo a una cuenta excluida", () => {
    const sales = parseFudoSales({ data: [rawSale()], included: [customer] });
    const plan = planSalesImport({ ...base, sales, existing: [existingRow({ client_id: "anon1", customer_name: null })], anonymousClientIds: new Set(["anon1"]), clientsByFudoId: new Map() });
    assert.equal(plan.anonRelinks[0]!.to_client_id, null);
  });
});

describe("M1: no se re-vincula a una cuenta verificada lo anterior a su verificación", () => {
  const sales = parseFudoSales({ data: [rawSale()], included: [customer] }); // creada 2026-12-12T20:00Z
  const verifiedPhone = new Map([["1155551234", "cuenta"]]);

  it("venta posterior a la verificación: se completa el cliente faltante", () => {
    const plan = planSalesImport({ ...base, sales, existing: [existingRow()], clientsByVerifiedPhone: verifiedPhone, verifiedSince: new Map([["cuenta", "2026-12-12T10:00:00Z"]]) });
    assert.deepEqual(plan.relinks, [{ client_id: "cuenta", orderIds: ["o1"] }]);
  });

  it("venta anterior: no se re-vincula (ni por teléfono verificado ni por fudo_customer_id)", () => {
    const since = new Map([["cuenta", "2026-12-13T00:00:00Z"]]);
    const plan = planSalesImport({ ...base, sales, existing: [existingRow()], clientsByVerifiedPhone: verifiedPhone, verifiedSince: since, clientsByFudoId: new Map([[77, "cuenta"]]) });
    assert.deepEqual(plan.relinks, []);
  });

  it("tampoco el anónimo de una venta vieja pasa a la cuenta", () => {
    const plan = planSalesImport({
      ...base, sales, existing: [existingRow({ client_id: "anon1", customer_name: null })], anonymousClientIds: new Set(["anon1"]),
      clientsByVerifiedPhone: verifiedPhone, verifiedSince: new Map([["cuenta", "2026-12-13T00:00:00Z"]]),
    });
    assert.equal(plan.anonRelinks[0]!.to_client_id, null);
  });

  it("la venta vieja cae a la ficha suelta del mismo teléfono si la hay, no a la cuenta", () => {
    const plan = planSalesImport({
      ...base, sales, existing: [], clientsByVerifiedPhone: verifiedPhone, clientsByPhone: new Map([["1155551234", "ficha"]]),
      verifiedSince: new Map([["cuenta", "2026-12-13T00:00:00Z"]]),
    });
    assert.equal(plan.inserts[0]!.client_id, "ficha");
  });

  it("una venta nueva con fecha de después va a la cuenta", () => {
    const plan = planSalesImport({ ...base, sales, existing: [], clientsByVerifiedPhone: verifiedPhone, verifiedSince: new Map([["cuenta", "2026-12-12T10:00:00Z"]]) });
    assert.equal(plan.inserts[0]!.client_id, "cuenta");
  });
});
