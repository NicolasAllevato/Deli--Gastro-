import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createTestDb } from "./helpers/sqlite-d1.ts";

const { reviewCanceledSales, CANCELED_REVIEW_DAYS } = await import("../workers/fudo-gateway/src/canceled-review.ts");
const { creditFudoSalePoints } = await import("../workers/fudo-gateway/src/sales-points.ts");
const { cronSchedule } = await import("../workers/fudo-gateway/src/cron-schedule.ts");

let db: ReturnType<typeof createTestDb>;

const sale = (id: number, createdAt: string, type = "TAKEAWAY") => ({
  type: "Sale",
  id: String(id),
  attributes: { createdAt, total: 1000, saleType: type, saleState: "CANCELED", comment: null },
  relationships: { customer: { data: null }, items: { data: [] }, payments: { data: [] } },
});
const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 19) + "Z";

/** Fudo falso: devuelve las anuladas pedidas y guarda las URLs; `fail` simula un error del servidor. */
function fakeFudo(canceled: Array<ReturnType<typeof sale>>, fail = false) {
  const urls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    if (fail) return new Response("{}", { status: 500 });
    const type = /saleType\]=eq\.(\S+?)&/.exec(url)?.[1];
    const data = url.includes("/sales?") ? canceled.filter((s) => s.attributes.saleType === type) : [];
    return new Response(JSON.stringify({ data, included: [] }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { urls, restore: () => { globalThis.fetch = original; } };
}

const kv = { get: async () => "token", put: async () => undefined } as never;
const env = () =>
  ({
    DB: db, FUDO_KV: kv, FUDO_API_URL: "http://x", FUDO_AUTH_URL: "http://x/auth", FUDO_PUBLIC_API_URL: "http://fudo.test",
    FUDO_API_KEY: "k", FUDO_API_SECRET: "s", FUDO_CLIENT_ID: "c", FUDO_CLIENT_SECRET: "s",
  }) as Parameters<typeof reviewCanceledSales>[0];

function seed() {
  db = createTestDb();
  db.raw.exec(`
    INSERT INTO "user" (id, email, role, createdAt, updatedAt) VALUES ('u-ana', 'ana@x.test', 'cliente', 'x', 'x');
    INSERT INTO clients (id, name, user_id, phone_verified_at) VALUES ('acc', 'Ana', 'u-ana', '2026-12-10T12:00:00.000Z');
  `);
}
const addOrder = (id: string, fudoId: number, status: string, state: string, clientId: string | null = "acc") =>
  db.raw
    .prepare("INSERT INTO orders (id, client_id, status, items_desc, total_cents, created_at, channel, fudo_order_id, fudo_sale_type, fudo_sale_state, fudo_source, fudo_payment) VALUES (?, ?, ?, '1x Muzza', 500000, '2026-12-12T20:00:00.000Z', 'fudo', ?, 'TAKEAWAY', ?, 'local', 'Efectivo')")
    .run(id, clientId, status, fudoId, state);
const order = (id: string) => ({ ...(db.raw.prepare("SELECT status, fudo_sale_state, total_cents FROM orders WHERE id = ?").get(id) as Record<string, unknown>) });
const points = () => (db.raw.prepare("SELECT total_points AS p FROM clients WHERE id = 'acc'").get() as { p: number }).p;
const count = (sql: string) => (db.raw.prepare(sql).get() as { n: number }).n;

describe("revisión diaria de ventas anuladas tarde", () => {
  beforeEach(seed);

  it("venta cerrada con puntos y anulada días después: pasa a Cancelado y devuelve los puntos una sola vez", async () => {
    addOrder("o1", 1001, "Finalizados", "CLOSED");
    await creditFudoSalePoints(env(), [1001]);
    assert.equal(points(), 25);
    const fudo = fakeFudo([sale(1001, daysAgo(3))]);
    try {
      assert.deepEqual(await reviewCanceledSales(env()), { seen: 1, canceled: 1, pointsReversed: 1, appOrdersCanceled: 0 });
      assert.deepEqual(order("o1"), { status: "Cancelado", fudo_sale_state: "CANCELED", total_cents: 500000 });
      assert.equal(points(), 0);
      assert.deepEqual(await reviewCanceledSales(env()), { seen: 1, canceled: 0, pointsReversed: 0, appOrdersCanceled: 0 });
      assert.equal(count("SELECT COUNT(*) AS n FROM points_ledger WHERE idempotency_key = 'earn-reversa:o1'"), 1);
      assert.equal(count("SELECT COUNT(*) AS n FROM fudo_sync_runs WHERE ok = 1"), 1);
    } finally {
      fudo.restore();
    }
  });

  it("pide solo anuladas de los últimos 60 días, una consulta por tipo, con el filtro in.(CANCELED)", async () => {
    const fudo = fakeFudo([]);
    try {
      await reviewCanceledSales(env(), new Date("2026-12-20T08:02:00Z"));
      assert.equal(CANCELED_REVIEW_DAYS, 60);
      const lists = fudo.urls.filter((u) => u.includes("/sales?"));
      assert.equal(lists.length, 2);
      for (const u of lists) {
        assert.ok(u.includes("filter[saleState]=in.(CANCELED)"));
        assert.ok(u.includes("gte.2026-10-21T08:02:00"));
      }
      assert.ok(lists.some((u) => u.includes("saleType]=eq.DELIVERY")) && lists.some((u) => u.includes("saleType]=eq.TAKEAWAY")));
    } finally {
      fudo.restore();
    }
  });

  it("ya cancelada: sin cambios, sin bitácora y sin constancias", async () => {
    addOrder("o1", 1001, "Cancelado", "CANCELED");
    const fudo = fakeFudo([sale(1001, daysAgo(3))]);
    try {
      assert.deepEqual(await reviewCanceledSales(env()), { seen: 1, canceled: 0, pointsReversed: 0, appOrdersCanceled: 0 });
      assert.equal(count("SELECT COUNT(*) AS n FROM fudo_sync_runs"), 0);
      assert.equal(count("SELECT COUNT(*) AS n FROM audit_log"), 0);
    } finally {
      fudo.restore();
    }
  });

  it("anulada sin puntos: pasa a Cancelado sin asientos ni constancias", async () => {
    addOrder("o1", 1001, "Finalizados", "CLOSED", null);
    const fudo = fakeFudo([sale(1001, daysAgo(3))]);
    try {
      assert.deepEqual(await reviewCanceledSales(env()), { seen: 1, canceled: 1, pointsReversed: 0, appOrdersCanceled: 0 });
      assert.equal(count("SELECT COUNT(*) AS n FROM points_ledger"), 0);
      assert.equal(count("SELECT COUNT(*) AS n FROM audit_log"), 0);
    } finally {
      fudo.restore();
    }
  });

  it("saldo en 0: la constancia de reversa no se repite en cada corrida diaria", async () => {
    addOrder("o1", 1001, "Finalizados", "CLOSED");
    await creditFudoSalePoints(env(), [1001]);
    db.raw.prepare("INSERT INTO points_ledger (id, client_id, delta, description) VALUES ('canje', 'acc', -25, 'Canje')").run();
    const fudo = fakeFudo([sale(1001, daysAgo(3))]);
    try {
      await reviewCanceledSales(env());
      await reviewCanceledSales(env());
      await reviewCanceledSales(env());
      assert.equal(count("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'puntos.reversa_incompleta'"), 1);
    } finally {
      fudo.restore();
    }
  });

  it("anulada que la app nunca importó: no se inserta", async () => {
    const fudo = fakeFudo([sale(2002, daysAgo(5), "DELIVERY")]);
    try {
      assert.deepEqual(await reviewCanceledSales(env()), { seen: 1, canceled: 0, pointsReversed: 0, appOrdersCanceled: 0 });
      assert.equal(count("SELECT COUNT(*) AS n FROM orders"), 0);
    } finally {
      fudo.restore();
    }
  });

  it("un pedido de la app (no channel fudo) con el mismo id no se toca", async () => {
    addOrder("o1", 1001, "Finalizados", "CLOSED");
    db.raw.prepare("UPDATE orders SET channel = 'web' WHERE id = 'o1'").run();
    const fudo = fakeFudo([sale(1001, daysAgo(3))]);
    try {
      await reviewCanceledSales(env());
      assert.equal(order("o1").status, "Finalizados");
    } finally {
      fudo.restore();
    }
  });

  it("error de Fudo: se lanza (el cron lo captura), no toca pedidos y queda registrado", async () => {
    addOrder("o1", 1001, "Finalizados", "CLOSED");
    const fudo = fakeFudo([], true);
    try {
      await assert.rejects(() => reviewCanceledSales(env()));
      assert.equal(order("o1").status, "Finalizados");
      assert.equal(count("SELECT COUNT(*) AS n FROM fudo_sync_runs WHERE ok = 0"), 1);
    } finally {
      fudo.restore();
    }
  });
});

describe("horario de la revisión de anuladas", () => {
  it("05:02 de Argentina (08:02 UTC), una vez por día y fuera del ciclo de 5 minutos", () => {
    const at = (h: number, m: number) => cronSchedule(m, h).canceledReview;
    assert.equal(at(8, 2), true);
    assert.equal(at(8, 7), false);
    assert.equal(at(9, 2), false);
    assert.equal(at(7, 2), false);
    assert.equal(cronSchedule(2, 8).full, false);
    assert.equal(cronSchedule(2).canceledReview, false);
    let runs = 0;
    for (let h = 0; h < 24; h++) for (let m = 0; m < 60; m++) if (at(h, m)) runs++;
    assert.equal(runs, 1);
  });
});
