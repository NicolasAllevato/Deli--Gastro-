import { describe, it } from "node:test";
import assert from "node:assert/strict";

const { loadReportData, reportWindowStart } = await import("../src/lib/reports/data.ts");
const { previousBounds } = await import("../src/lib/reports/range.ts");

const NOW = new Date("2026-12-15T15:00:00.000Z");

interface Call { table: string; filters: Array<[string, string]> }

/** Base falsa: las lecturas de `orders` devuelven páginas llenas si `endless`, o 3 filas. */
function stubDb(endless: boolean) {
  const calls: Call[] = [];
  let seq = 0;
  const page = (table: string, size: number) =>
    Array.from({ length: size }, () => {
      seq += 1;
      return { id: `${table}-${seq}`, client_id: null, status: "Finalizados", total: "100", delivery_fee: "0", channel: "web", name: "x", rating: 5, created_at: new Date(Date.UTC(2026, 11, 1) - seq * 1000).toISOString() };
    });
  const db = {
    from(table: string) {
      const call: Call = { table, filters: [] };
      calls.push(call);
      const q: Record<string, unknown> = {
        select: () => q,
        gte: (c: string, v: string) => (call.filters.push([`gte:${c}`, v]), q),
        lt: (c: string, v: string) => (call.filters.push([`lt:${c}`, v]), q),
        or: () => q,
        order: () => q,
        limit: (n: number) => Promise.resolve({ data: table === "orders" && endless ? page(table, n) : page(table, 3), error: null }),
        then: (resolve: (v: unknown) => unknown) => resolve({ data: [], error: null }),
      };
      return q;
    },
  };
  return { db: db as never, calls };
}

describe("loadReportData", () => {
  it("la ventana empieza donde empieza el período anterior más viejo", () => {
    const since = reportWindowStart(NOW);
    for (const key of ["today", "last_30_days", "last_month"] as const) {
      assert.ok(since <= previousBounds(key, NOW).from, key);
    }
    assert.equal(since, previousBounds("last_month", NOW).from);
  });

  it("filtra pedidos y reseñas por la ventana y deja el historial aparte", async () => {
    const { db, calls } = stubDb(false);
    const data = await loadReportData(db, NOW);
    const since = reportWindowStart(NOW);
    const orderCalls = calls.filter((c) => c.table === "orders");
    assert.ok(orderCalls.some((c) => c.filters.some(([k, v]) => k === "gte:created_at" && v === since)));
    assert.ok(orderCalls.some((c) => c.filters.some(([k, v]) => k === "lt:created_at" && v === since)));
    assert.ok(calls.filter((c) => c.table === "reviews").every((c) => c.filters.some(([k, v]) => k === "gte:created_at" && v === since)));
    assert.equal(data.truncated, false);
    assert.equal(data.historyTruncated, false);
    assert.equal(typeof data.orders[0]?.total, "number");
  });

  it("avisa en vez de cortar en silencio cuando hay más pedidos que el tope", async () => {
    const { db } = stubDb(true);
    const data = await loadReportData(db, NOW);
    assert.equal(data.truncated, true);
    assert.equal(data.historyTruncated, true);
    assert.equal(data.orders.length, 20 * 1000);
  });
});
