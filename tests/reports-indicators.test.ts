import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { elapsedDays, previousBounds, rangeBounds } from "../src/lib/reports/range.ts";
import {
  buildIndicators, ordersByHour, peakHour, repurchaseRate, serviceKind, serviceMix, whatsappShare,
  type ReportOrder,
} from "../src/lib/reports/analytics.ts";
import { absoluteDelta, dayLabel, formatShare, hourRange, pctChange, percentDelta } from "../src/lib/reports/format.ts";

// 2026-10-04T15:00Z = domingo 4 de octubre, 12:00 en Buenos Aires.
const NOW = new Date("2026-10-04T15:00:00Z");

const order = (partial: Partial<ReportOrder> & Pick<ReportOrder, "id">): ReportOrder => ({
  client_id: "c1", status: "Finalizados", total: 1000, delivery_fee: 100, channel: "web", payment_method: "Efectivo",
  items_desc: "1x Pizza", created_at: "2026-10-04T14:00:00Z", accepted_at: null, ready_at: null, picked_up_at: null, delivered_at: null,
  ...partial,
});

describe("previousBounds", () => {
  it("hoy se compara con ayer hasta la misma hora", () => {
    assert.deepEqual(previousBounds("today", NOW), { from: "2026-10-03T03:00:00.000Z", to: "2026-10-03T15:00:00.000Z" });
  });
  it("ayer se compara con anteayer completo", () => {
    assert.deepEqual(previousBounds("yesterday", NOW), { from: "2026-10-02T03:00:00.000Z", to: "2026-10-03T03:00:00.000Z" });
  });
  it("los últimos 7 días se comparan con los 7 anteriores (mismo tramo transcurrido)", () => {
    const prev = previousBounds("last_7_days", NOW);
    assert.equal(prev.from, "2026-09-21T03:00:00.000Z");
    assert.ok(new Date(prev.to).getTime() <= new Date("2026-09-28T03:00:00.000Z").getTime());
  });
  it("este mes se compara con el mismo avance del mes pasado", () => {
    const prev = previousBounds("this_month", NOW);
    assert.equal(prev.from, "2026-09-01T03:00:00.000Z");
    assert.equal(prev.to, "2026-09-04T15:00:00.000Z");
  });
  it("el mes pasado se compara con el anterior, sin pisar el período actual", () => {
    assert.deepEqual(previousBounds("last_month", NOW), { from: "2026-08-01T03:00:00.000Z", to: "2026-09-01T03:00:00.000Z" });
  });
});

describe("elapsedDays", () => {
  it("cuenta los días transcurridos, mínimo uno", () => {
    assert.equal(elapsedDays(rangeBounds("today", NOW), NOW), 1);
    assert.equal(elapsedDays(rangeBounds("last_7_days", NOW), NOW), 7);
    assert.equal(elapsedDays(rangeBounds("this_month", NOW), NOW), 4);
    assert.equal(elapsedDays(rangeBounds("last_month", NOW), NOW), 30);
  });
});

describe("serviceKind y serviceMix", () => {
  it("en Fudo manda el tipo de venta", () => {
    assert.equal(serviceKind({ channel: "fudo", fudo_sale_type: "EAT-IN" }), "salon");
    assert.equal(serviceKind({ channel: "fudo", fudo_sale_type: "TAKEAWAY" }), "pickup");
    assert.equal(serviceKind({ channel: "fudo", fudo_sale_type: "DELIVERY" }), "delivery");
    assert.equal(serviceKind({ channel: "fudo", fudo_sale_type: null }), null);
  });
  it("en la app manda fulfillment; mostrador sin dato no se adivina", () => {
    assert.equal(serviceKind({ channel: "web", fulfillment: "pickup" }), "pickup");
    assert.equal(serviceKind({ channel: "whatsapp", fulfillment: "delivery" }), "delivery");
    assert.equal(serviceKind({ channel: "web" }), "delivery");
    assert.equal(serviceKind({ channel: "mostrador" }), null);
  });
  it("reparte los pedidos vendidos y deja aparte los sin modalidad y los cancelados", () => {
    const bounds = rangeBounds("last_7_days", NOW);
    const mix = serviceMix([
      order({ id: "1", fulfillment: "delivery" }),
      order({ id: "2", fulfillment: "pickup" }),
      order({ id: "3", channel: "fudo", fudo_sale_type: "EAT-IN" }),
      order({ id: "4", channel: "mostrador" }),
      order({ id: "5", status: "Cancelado" }),
    ], bounds);
    assert.deepEqual(mix, { delivery: 1, pickup: 1, salon: 1, unknown: 1, total: 4 });
  });
});

describe("ordersByHour y peakHour", () => {
  const bounds = rangeBounds("last_7_days", NOW);
  const orders = [
    order({ id: "1", created_at: "2026-10-03T00:10:00Z" }), // 21 h en Buenos Aires
    order({ id: "2", created_at: "2026-10-03T00:50:00Z" }), // 21 h
    order({ id: "3", created_at: "2026-10-03T23:30:00Z" }), // 20 h
    order({ id: "4", created_at: "2026-10-03T23:40:00Z", status: "Cancelado" }),
  ];
  it("agrupa por hora local y ordena", () => {
    assert.deepEqual(ordersByHour(orders, bounds), [{ hour: 20, orders: 1 }, { hour: 21, orders: 2 }]);
  });
  it("la hora pico es la de más pedidos, con su parte del total", () => {
    assert.deepEqual(peakHour(ordersByHour(orders, bounds)), { hour: 21, orders: 2, share: 0.667 });
  });
  it("sin pedidos no hay hora pico", () => {
    assert.equal(peakHour([]), null);
  });
});

describe("recompra, WhatsApp y variaciones", () => {
  it("recompra es la parte de pedidos de clientes que ya habían pedido", () => {
    assert.equal(repurchaseRate({ newCustomers: 1, returningCustomers: 3, ordersFromNew: 1, ordersFromReturning: 3 }), 0.75);
    assert.equal(repurchaseRate({ newCustomers: 0, returningCustomers: 0, ordersFromNew: 0, ordersFromReturning: 0 }), null);
  });
  it("pedidos y parte de ventas de WhatsApp", () => {
    const bounds = rangeBounds("last_7_days", NOW);
    const share = whatsappShare([
      order({ id: "1", channel: "whatsapp", total: 1000 }),
      order({ id: "2", channel: "web", total: 3000 }),
      order({ id: "3", channel: "whatsapp", total: 5000, status: "Cancelado" }),
    ], bounds);
    assert.deepEqual(share, { orders: 1, revenueShare: 0.25 });
    assert.deepEqual(whatsappShare([], bounds), { orders: 0, revenueShare: null });
  });
  it("pctChange no inventa base cuando antes no hubo nada", () => {
    assert.equal(pctChange(120, 100), 20);
    assert.equal(pctChange(80, 100), -20);
    assert.equal(pctChange(50, 0), null);
  });
  it("los textos de variación marcan si es bueno o malo", () => {
    assert.equal(percentDelta(null), null);
    assert.deepEqual(percentDelta(12), { text: "▲ 12% vs período anterior", tone: "up" });
    assert.equal(percentDelta(0.2)?.tone, "flat");
    assert.deepEqual(absoluteDelta(40, 37, "min", false), { text: "▲ 3 min más que antes", tone: "down" });
    assert.deepEqual(absoluteDelta(36, 37, "min", false), { text: "▼ 1 min menos que antes", tone: "up" });
    assert.deepEqual(absoluteDelta(8, 3, "", true), { text: "▲ 5 más que antes", tone: "up" });
    assert.equal(absoluteDelta(null, 3, "min", false), null);
  });
  it("formatos", () => {
    assert.equal(formatShare(0.756), "76%");
    assert.equal(formatShare(null), "—");
    assert.equal(hourRange(21), "21 a 22 h");
    assert.equal(dayLabel("2026-10-04"), "Dom 04/10");
  });
});

describe("buildIndicators", () => {
  it("junta promedios por día, comparación con el período anterior y modalidad", () => {
    const bounds = rangeBounds("last_7_days", NOW);
    const prev = previousBounds("last_7_days", NOW);
    const orders = [
      order({ id: "1", total: 7000, client_id: "a", created_at: "2026-10-03T14:00:00Z" }),
      order({ id: "2", total: 7000, client_id: "b", created_at: "2026-10-02T14:00:00Z", fulfillment: "pickup" }),
      order({ id: "3", total: 5000, client_id: "c", created_at: "2026-09-25T14:00:00Z" }),
    ];
    const ind = buildIndicators(orders, bounds, prev, 7);
    assert.equal(ind.ordersPerDay, 0.3);
    assert.equal(ind.avgRevenuePerDay, 2000);
    assert.equal(ind.mix.pickup, 1);
    assert.equal(ind.previous.hasData, true);
    assert.equal(ind.previous.orders, 1);
    assert.equal(ind.previous.revenue, 5000);
    assert.equal(ind.previous.newCustomers, 1);
    assert.equal(ind.peak?.hour, 11);
  });
  it("sin datos del período anterior no hay base de comparación", () => {
    const bounds = rangeBounds("today", NOW);
    const ind = buildIndicators([order({ id: "1" })], bounds, previousBounds("today", NOW), 1);
    assert.equal(ind.previous.hasData, false);
    assert.equal(ind.previous.avgDeliveryMinutes, null);
  });
});
