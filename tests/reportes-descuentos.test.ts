import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { rangeBounds } from "../src/lib/reports/range.ts";
import { salesSummary, type ReportOrder } from "../src/lib/reports/analytics.ts";
import { ORDERS_CSV_HEADERS, ordersCsvRows } from "../src/lib/reports/orders-csv.ts";
import { toCsv } from "../src/lib/reports/csv.ts";

const NOW = new Date("2026-10-04T15:00:00Z");
const RANGE = rangeBounds("last_7_days", NOW);

const order = (partial: Partial<ReportOrder> & Pick<ReportOrder, "id">): ReportOrder => ({
  client_id: "c1", status: "Finalizados", total: 1000, delivery_fee: 0, channel: "fudo", payment_method: null,
  items_desc: "1x Pizza", created_at: "2026-10-04T14:00:00Z", accepted_at: null, ready_at: null, picked_up_at: null, delivered_at: null,
  ...partial,
});

describe("descuentos en los informes de ventas", () => {
  const orders = [
    order({ id: "1", total: 16960, discount: 4240 }),
    order({ id: "2", total: 2000 }),
    order({ id: "3", total: 500, discount: null }),
    order({ id: "4", total: 100, status: "Cancelado", discount: 999 }),
    order({ id: "5", total: 100, discount: 50, created_at: "2026-08-01T14:00:00Z" }),
  ];

  it("suma el importe descontado y cuenta los pedidos con descuento, sin canceladas ni fuera del período", () => {
    const s = salesSummary(orders, RANGE, "none");
    assert.equal(s.discounts, 4240);
    assert.equal(s.discountedOrders, 1);
  });

  it("los ingresos siguen siendo el total cobrado", () => {
    assert.equal(salesSummary(orders, RANGE, "none").revenue, 16960 + 2000 + 500);
  });

  it("sin descuentos todo en cero", () => {
    const s = salesSummary([order({ id: "9" })], RANGE, "none");
    assert.deepEqual([s.discounts, s.discountedOrders], [0, 0]);
  });
});

describe("CSV de pedidos", () => {
  it("lleva la columna Descuento (0 si no hubo)", () => {
    const rows = ordersCsvRows([order({ id: "aaaaaaaa-1", total: 16960, discount: 4240 }), order({ id: "bbbbbbbb-2", created_at: "2026-10-04T15:00:00Z" })], new Map(), RANGE);
    assert.equal(ORDERS_CSV_HEADERS.at(-1), "Descuento");
    assert.deepEqual(rows.map((r) => r.at(-1)), [4240, 0]);
    assert.equal(rows[0]!.length, ORDERS_CSV_HEADERS.length);
    assert.match(toCsv(ORDERS_CSV_HEADERS, rows), /Total,Envío,Descuento/);
  });
});
