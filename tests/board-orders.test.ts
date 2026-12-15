/** Tablero: los pedidos en curso se ven siempre, aunque haya muchos más nuevos; los finalizados tienen tope. */
import { it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createTestDb, actors } from "./helpers/sqlite-d1.ts";
import { executeD1Plan, type Plan } from "../src/lib/data/plan-sql.ts";

const { createFakeClient } = await import("../src/lib/demo/fake-client.ts");
const { listBoardOrders, BOARD_FINISHED_LIMIT } = await import("../src/lib/orders-server.ts");

it("un programado viejo y los pedidos en curso no se pierden detrás de 150 finalizados nuevos; los cancelados no entran", async () => {
  const sqlite = createTestDb();
  const db = createFakeClient({
    execute: async (plan) => executeD1Plan(sqlite, actors.system, plan as unknown as Plan),
    getUser: async () => null,
    signIn: async () => ({ error: { message: "no" } }),
    signOut: async () => {},
  });
  const insert = sqlite.raw.prepare(`INSERT INTO orders (id, status, items_desc, total_cents, channel, created_at) VALUES (?, ?, 'x', 100, 'web', ?)`);
  insert.run("programado", "Recibidos", "2026-01-01T00:00:00.000Z");
  insert.run("preparando", "En Preparación", "2026-01-02T00:00:00.000Z");
  insert.run("camino", "En Camino", "2026-01-03T00:00:00.000Z");
  insert.run("cancelado", "Cancelado", "2026-12-01T00:00:00.000Z");
  for (let i = 0; i < 150; i++) insert.run(`f${i}`, "Finalizados", `2026-06-${String(1 + (i % 28)).padStart(2, "0")}T${String(i % 24).padStart(2, "0")}:00:00.000Z`);

  const orders = await listBoardOrders(db as never);
  const ids = new Set(orders.map((o) => o.id));
  for (const id of ["programado", "preparando", "camino"]) assert.ok(ids.has(id), `${id} desapareció del tablero`);
  assert.ok(!ids.has("cancelado"));
  assert.equal(orders.filter((o) => o.status === "Finalizados").length, BOARD_FINISHED_LIMIT);
  const times = orders.map((o) => o.created_at);
  assert.deepEqual(times, [...times].sort().reverse());
});
