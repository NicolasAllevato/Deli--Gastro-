import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createDemoDb, type DemoDb } from "./helpers/demo-db.ts";

const { applyFudoStatus } = await import("../src/lib/fudo/status.ts");
const { reverseEarnedPoints } = await import("../src/lib/orders-server.ts");

/** Un pedido de Fudo en curso de la primera cuenta del demo, con la verificación y el origen que pida cada caso. */
function scenario(opts: { verified?: string | null; userId?: string | null; source?: string; channel?: string; createdAt?: string } = {}) {
  const demo = createDemoDb();
  const client = demo.store.clients[0]!;
  client.user_id = opts.userId === undefined ? "u-demo" : opts.userId;
  client.phone_verified_at = opts.verified === undefined ? "2026-12-01T00:00:00.000Z" : opts.verified;
  const before = Number(client.total_points);
  const row = demo.store.orders.find((o) => o.status === "Recibidos")!;
  Object.assign(row, {
    client_id: client.id, channel: opts.channel ?? "fudo", fudo_order_id: 4242, fudo_source: opts.source ?? "local", fudo_payment: "Efectivo",
    total: 5000, points_earned: null, created_at: opts.createdAt ?? "2026-12-12T20:00:00.000Z",
  });
  return { demo, client, row, before };
}
const earns = (demo: DemoDb, orderId: string) => demo.store.points_ledger.filter((l) => l.order_id === orderId).map((l) => ({ delta: Number(l.delta), key: l.idempotency_key }));

describe("webhook ORDER-CLOSED de una venta de Fudo: misma compuerta que el sync", () => {
  it("cuenta verificada y venta posterior: suma con la clave earn:<id>", async () => {
    const { demo, client, row, before } = scenario();
    await applyFudoStatus(demo.db, { event: "ORDER-CLOSED", orderId: String(row.id) });
    assert.deepEqual(earns(demo, String(row.id)), [{ delta: 25, key: `earn:${row.id}` }]);
    assert.equal(Number(client.total_points), before + 25);
  });

  it("ficha sin cuenta, cuenta sin verificar o venta anterior: no suma (antes acreditaba a fichas sin cuenta)", async () => {
    for (const opts of [{ userId: null }, { verified: null }, { createdAt: "2026-11-30T20:00:00.000Z" }, { source: "pedidosya" }]) {
      const { demo, row } = scenario(opts);
      await applyFudoStatus(demo.db, { event: "ORDER-CLOSED", orderId: String(row.id) });
      assert.deepEqual(earns(demo, String(row.id)), [], JSON.stringify(opts));
    }
  });

  it("un retiro propio (web) enviado a Fudo sigue acreditando al completarse (el delivery lo hace la entrega en la app)", async () => {
    const { demo, row } = scenario({ channel: "web", userId: null, verified: null });
    row.fulfillment = "pickup";
    await applyFudoStatus(demo.db, { event: "ORDER-CLOSED", orderId: String(row.id) });
    assert.equal(earns(demo, String(row.id)).length, 1);
  });

  it("si el sync ya acreditó (misma clave), el webhook no suma otra vez", async () => {
    const { demo, client, row, before } = scenario();
    demo.store.points_ledger.push({ id: crypto.randomUUID(), client_id: client.id, order_id: row.id, delta: 25, description: "sync", idempotency_key: `earn:${row.id}`, created_at: new Date().toISOString() });
    client.total_points = before + 25;
    await applyFudoStatus(demo.db, { event: "ORDER-CLOSED", orderId: String(row.id) });
    assert.equal(Number(client.total_points), before + 25);
  });
});

describe("reverseEarnedPoints", () => {
  it("asiento negativo único, hasta lo disponible", async () => {
    const { demo, client, row } = scenario();
    await applyFudoStatus(demo.db, { event: "ORDER-CLOSED", orderId: String(row.id) });
    client.total_points = 10; // gastó parte
    assert.equal(await reverseEarnedPoints(demo.db, String(row.id)), 10);
    assert.equal(Number(client.total_points), 0);
    assert.equal(await reverseEarnedPoints(demo.db, String(row.id)), 0);
    assert.deepEqual(earns(demo, String(row.id)).map((e) => e.key), [`earn:${row.id}`, `earn-reversa:${row.id}`]);
  });

  it("sin puntos ganados por ese pedido no hace nada", async () => {
    const { demo, row } = scenario();
    assert.equal(await reverseEarnedPoints(demo.db, String(row.id)), 0);
  });
});
