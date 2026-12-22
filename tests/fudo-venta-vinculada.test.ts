import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTestDb } from "./helpers/sqlite-d1.ts";
import "./helpers/alias.ts";

const { planAppLinks, loadLinkCandidates, SENT_LINK_WINDOW_MS, UNCONFIRMED_HOLD_MS } = await import("../workers/fudo-gateway/src/app-link.ts");
const { statusEventsToForward } = await import("../workers/fudo-gateway/src/linked-status.ts");
const { planSalesImport } = await import("../workers/fudo-gateway/src/sales.ts");
const { syncSales, rotatingSlice } = await import("../workers/fudo-gateway/src/sales-sync.ts");
const { claimOrder, markSent } = await import("../workers/fudo-gateway/src/db.ts");
const { parseFudoWebhook } = await import("../workers/fudo-gateway/src/payload.ts");
const { reviewCanceledSales } = await import("../workers/fudo-gateway/src/canceled-review.ts");
const { UNCONFIRMED_SEND_ERROR } = await import("../workers/fudo-gateway/src/db.ts");

type Sale = Parameters<typeof planAppLinks>[0][number];
type Candidate = Parameters<typeof planAppLinks>[1][number];

const NOW = Date.parse("2026-12-22T21:30:00Z");
const PHONE = "+5491156194690";

const fsale = (id: number, createdAt: string, over: Partial<Sale> = {}): Sale => ({
  id, createdAt, closedAt: null, total: 9600, saleType: "DELIVERY", saleState: "IN-COURSE", customerId: null,
  anon: { name: "Ana", phone: PHONE, address: null }, customer: null, customerName: null, comment: null, itemIds: [], paymentIds: [], ...over,
});
const cand = (id: string, at: string, over: Partial<Candidate> = {}): Candidate => ({
  id, kind: "sent", totalCents: 960000, phoneKey: "1156194690", at: Date.parse(at), ...over,
});

describe("planAppLinks: venta de la API pública ↔ pedido enviado por /orders", () => {
  it("vincula con mismo total, mismos 10 dígitos del teléfono y hora dentro de 120 s", () => {
    const plan = planAppLinks([fsale(51512, "2026-12-22T21:25:23Z")], [cand("o1", "2026-12-22T21:25:23Z")], NOW);
    assert.deepEqual(plan.links, [{ orderId: "o1", saleId: 51512 }]);
    assert.equal(plan.deferred.size, 0);
  });

  it("no vincula si cambia el total, el teléfono o la hora pasa de 120 s; solo DELIVERY", () => {
    const base = "2026-12-22T21:25:23Z";
    assert.equal(planAppLinks([fsale(1, base, { total: 9601 })], [cand("o", base)], NOW).links.length, 0);
    assert.equal(planAppLinks([fsale(1, base)], [cand("o", base, { phoneKey: "1100000000" })], NOW).links.length, 0);
    assert.equal(planAppLinks([fsale(1, base)], [cand("o", base, { phoneKey: null })], NOW).links.length, 0);
    assert.equal(planAppLinks([fsale(1, base)], [cand("o", new Date(Date.parse(base) + SENT_LINK_WINDOW_MS + 1000).toISOString())], NOW).links.length, 0);
    assert.equal(planAppLinks([fsale(1, base, { saleType: "TAKEAWAY" })], [cand("o", base)], NOW).links.length, 0);
  });

  it("uno a uno: dos pedidos iguales toman el más cercano en hora y cada venta un solo pedido", () => {
    const sales = [fsale(1, "2026-12-22T21:25:00Z"), fsale(2, "2026-12-22T21:25:50Z")];
    const cands = [cand("lejos", "2026-12-22T21:25:58Z"), cand("cerca", "2026-12-22T21:25:02Z")];
    const plan = planAppLinks(sales, cands, NOW);
    assert.deepEqual(plan.links.map((l) => `${l.saleId}:${l.orderId}`).sort(), ["1:cerca", "2:lejos"]);
    const single = planAppLinks([fsale(1, "2026-12-22T21:25:00Z")], cands, NOW);
    assert.deepEqual(single.links, [{ orderId: "cerca", saleId: 1 }]);
  });

  it("un envío «sin confirmar» reciente retiene la venta; pasados unos minutos se vincula", () => {
    const at = new Date(NOW - 60_000).toISOString();
    const inFlight = cand("o1", at, { kind: "in_flight" });
    const sale = fsale(7, at);
    const recent = planAppLinks([sale], [inFlight], NOW);
    assert.deepEqual(recent.links, []);
    assert.ok(recent.deferred.has(7));
    const later = planAppLinks([sale], [inFlight], NOW + UNCONFIRMED_HOLD_MS);
    assert.deepEqual(later.links, [{ orderId: "o1", saleId: 7 }]);
    assert.equal(later.deferred.size, 0);
  });

  it("un envío dudoso («Puede haberse creado en Fudo») se vincula enseguida", () => {
    const at = new Date(NOW - 30_000).toISOString();
    const plan = planAppLinks([fsale(8, at)], [cand("o2", at, { kind: "uncertain" })], NOW);
    assert.deepEqual(plan.links, [{ orderId: "o2", saleId: 8 }]);
  });

  it("un pedido enviado gana al dudoso para la misma venta", () => {
    const at = "2026-12-22T21:25:23Z";
    const plan = planAppLinks([fsale(9, at)], [cand("dudoso", at, { kind: "uncertain" }), cand("enviado", at)], NOW);
    assert.deepEqual(plan.links, [{ orderId: "enviado", saleId: 9 }]);
  });
});

describe("statusEventsToForward: estado de la venta vinculada → pedido de la app", () => {
  const linked = (status: string, picked: string | null = null) => [{ id: "o1", status, picked_up_at: picked, fudo_linked_sale_id: 5 }];
  const sale = (saleState: string) => [fsale(5, "2026-12-22T21:25:23Z", { saleState })];

  it("traduce cada estado al evento del webhook", () => {
    const cases: Array<[string, string]> = [
      ["CANCELED", "ORDER-REJECTED"], ["PAYMENT-PROCESS", "ORDER-CONFIRMED"], ["READY-TO-DELIVER", "ORDER-READY-TO-DELIVER"],
      ["DELIVERY-SENT", "ORDER-DELIVERY-SENT"], ["CLOSED", "ORDER-CLOSED"],
    ];
    for (const [state, event] of cases) assert.deepEqual(statusEventsToForward(sale(state), linked("Recibidos")), [{ orderId: "o1", event }], state);
    assert.deepEqual(statusEventsToForward(sale("IN-COURSE"), linked("Recibidos")), []);
  });

  it("solo avanza y es idempotente: si el pedido ya está ahí no reenvía", () => {
    assert.deepEqual(statusEventsToForward(sale("CANCELED"), linked("Cancelado")), []);
    assert.deepEqual(statusEventsToForward(sale("CLOSED"), linked("Finalizados")), []);
    assert.deepEqual(statusEventsToForward(sale("PAYMENT-PROCESS"), linked("En Camino")), []);
    assert.equal(statusEventsToForward(sale("DELIVERY-SENT"), linked("En Camino")).length, 1, "marca la salida si falta");
    assert.deepEqual(statusEventsToForward(sale("DELIVERY-SENT"), linked("En Camino", "2026-12-22T21:30:00Z")), []);
  });
});

describe("statusEventsToForward: reglas de entrega y anulación", () => {
  const linked = (status: string, fulfillment = "delivery") => [{ id: "o1", status, picked_up_at: null, fudo_linked_sale_id: 5, fulfillment }];
  const sale = (saleState: string) => [fsale(5, "2026-12-22T21:25:23Z", { saleState })];

  it("CLOSED en un delivery se envía una sola vez (queda la constancia) y nunca sobre uno ya entregado", () => {
    assert.deepEqual(statusEventsToForward(sale("CLOSED"), linked("En Camino")), [{ orderId: "o1", event: "ORDER-CLOSED" }]);
    assert.deepEqual(statusEventsToForward(sale("CLOSED"), linked("En Camino"), new Set(["o1"])), []);
    assert.deepEqual(statusEventsToForward(sale("CLOSED"), linked("Finalizados")), []);
  });

  it("CANCELED alcanza también a un pedido ya «Finalizados» (anulado después de entregarse) y solo una vez", () => {
    assert.deepEqual(statusEventsToForward(sale("CANCELED"), linked("Finalizados")), [{ orderId: "o1", event: "ORDER-REJECTED" }]);
    assert.deepEqual(statusEventsToForward(sale("CANCELED"), linked("Cancelado")), []);
  });
});

describe("planSalesImport: venta que pasó a salón", () => {
  type Existing = Parameters<typeof planSalesImport>[0]["existing"];
  const existing = (status: string, state: string): Existing => [{ id: "o1", fudo_order_id: 50877, channel: "fudo", status, fudo_sale_state: state, total: 40700 }];
  const plan = (sale: Sale, rows = existing("Recibidos", "IN-COURSE")) =>
    planSalesImport({ sales: [sale], itemsBySale: new Map(), productsByFudoId: new Map(), existing: rows, clientsByFudoId: new Map(), clientsByPhone: new Map(), now: "2026-12-22T21:30:00.000Z" });

  it("EAT-IN CLOSED sobre un pedido de Fudo existente: solo estado, sin total ni descuento", () => {
    const p = plan(fsale(50877, "2026-12-18T20:00:00Z", { saleType: "EAT-IN", saleState: "CLOSED", total: 78100, closedAt: "2026-12-18T22:00:00Z" }));
    assert.equal(p.updates.length, 1);
    assert.deepEqual(p.updates[0], { id: "o1", status: "Finalizados", fudo_sale_state: "CLOSED", delivered_at: "2026-12-18T22:00:00Z" });
    assert.equal(p.inserts.length, 0);
  });

  it("EAT-IN CANCELED pasa a Cancelado; una EAT-IN nueva o de un pedido de la app no se toca", () => {
    assert.equal(plan(fsale(50877, "2026-12-18T20:00:00Z", { saleType: "EAT-IN", saleState: "CANCELED" })).updates[0]?.status, "Cancelado");
    assert.deepEqual(plan(fsale(60000, "2026-12-18T20:00:00Z", { saleType: "EAT-IN", saleState: "CLOSED" }), []).inserts, []);
    const app: Existing = [{ id: "o1", fudo_order_id: 50877, channel: "web", status: "Recibidos", fudo_sale_state: null }];
    assert.deepEqual(plan(fsale(50877, "2026-12-18T20:00:00Z", { saleType: "EAT-IN", saleState: "CLOSED" }), app).updates, []);
  });

  it("sin cambios no escribe nada", () => {
    const p = plan(fsale(50877, "2026-12-18T20:00:00Z", { saleType: "EAT-IN", saleState: "CLOSED" }), existing("Finalizados", "CLOSED"));
    assert.deepEqual(p.updates, []);
  });
});

describe("syncSales con ventas vinculadas (D1 de prueba)", () => {
  const minutesAgo = (m: number) => new Date(NOW_REAL() - m * 60_000).toISOString().slice(0, 19) + "Z";
  function NOW_REAL() { return Date.now(); }

  const rawSale = (id: number, createdAt: string, state = "IN-COURSE", extra: Record<string, unknown> = {}) => ({
    type: "Sale", id: String(id),
    attributes: { createdAt, total: 9600, saleType: "DELIVERY", saleState: state, comment: null, anonymousCustomer: { name: "Ana", phone: PHONE, address: null }, ...extra },
    relationships: { customer: { data: null }, items: { data: [] }, payments: { data: [] } },
  });

  function fakeFudo(all: Array<ReturnType<typeof rawSale>>) {
    const appCalls: Array<{ url: string; body: { event: string; orderId: string } }> = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
      if (url.startsWith("http://app.test")) {
        appCalls.push({ url, body: JSON.parse(String(init?.body)) });
        return json({ applied: true });
      }
      const byId = /\/sales\/(\d+)\?/.exec(url);
      if (byId) {
        const found = all.find((s) => s.id === byId[1]);
        return found ? json({ data: found, included: [] }) : new Response("{}", { status: 404 });
      }
      if (url.includes("/sales?")) {
        const from = /gte\.([0-9T:-]+)/.exec(url)?.[1] ?? "";
        const type = /saleType\]=eq\.(\S+?)&/.exec(url)?.[1];
        const canceledOnly = url.includes("filter[saleState]=in.(CANCELED)");
        return json({ data: all.filter((s) => s.attributes.createdAt.slice(0, 19) >= from && s.attributes.saleType === type && (!canceledOnly || s.attributes.saleState === "CANCELED")), included: [] });
      }
      return json({ data: [] });
    }) as typeof fetch;
    return { appCalls, restore: () => { globalThis.fetch = original; } };
  }

  const kv = { get: async () => "token", put: async () => undefined } as never;
  const envOf = (db: ReturnType<typeof createTestDb>) =>
    ({
      DB: db, FUDO_KV: kv, FUDO_API_URL: "http://x", FUDO_AUTH_URL: "http://x/auth", FUDO_PUBLIC_API_URL: "http://fudo.test",
      FUDO_API_KEY: "k", FUDO_API_SECRET: "s", FUDO_CLIENT_ID: "c", FUDO_CLIENT_SECRET: "s", APP_URL: "http://app.test", FUDO_GATEWAY_SECRET: "gw",
    }) as Parameters<typeof syncSales>[0];

  function seedApp(db: ReturnType<typeof createTestDb>, o: { id?: string; status?: string; sync?: string; syncedAt?: string | null; error?: string | null; claimedAt?: string | null; fudoOrderId?: number | null } = {}) {
    db.raw.exec(`INSERT OR IGNORE INTO clients (id, name, phone) VALUES ('c1', 'Ana', '${PHONE}')`);
    db.raw
      .prepare("INSERT INTO orders (id, client_id, status, items_desc, total_cents, channel, fudo_order_id, fudo_sync_status, fudo_synced_at, fudo_error) VALUES (?, 'c1', ?, 'x', 960000, 'web', ?, ?, ?, ?)")
      .run(o.id ?? "app1", o.status ?? "Recibidos", o.fudoOrderId === undefined ? 1606 : o.fudoOrderId, o.sync ?? "sent", o.syncedAt ?? null, o.error ?? null);
    if (o.claimedAt) db.raw.prepare("UPDATE orders SET fudo_synced_at = ? WHERE id = ?").run(o.claimedAt, o.id ?? "app1");
  }
  const count = (db: ReturnType<typeof createTestDb>, sql: string) => (db.raw.prepare(sql).get() as { n: number }).n;

  it("la venta del pedido enviado por /orders se vincula y no se inserta; la corrida siguiente tampoco", async () => {
    const db = createTestDb();
    const at = minutesAgo(5);
    seedApp(db, { syncedAt: new Date(Date.parse(at) + 1000).toISOString() });
    const fudo = fakeFudo([rawSale(51512, at)]);
    try {
      const r = await syncSales(envOf(db), false, null, { quick: true });
      assert.equal(r.ordersCreated, 0);
      assert.equal((db.raw.prepare("SELECT fudo_linked_sale_id AS v, fudo_sale_id AS s FROM orders WHERE id = 'app1'").get() as { v: number; s: number | null }).v, 51512);
      assert.equal(count(db, "SELECT COUNT(*) AS n FROM orders WHERE channel = 'fudo'"), 0);
      await syncSales(envOf(db), false, null, { quick: true });
      assert.equal(count(db, "SELECT COUNT(*) AS n FROM orders WHERE channel = 'fudo'"), 0);
    } finally {
      fudo.restore();
    }
  });

  it("una venta DELIVERY sin pedido de la app que coincida se importa como siempre", async () => {
    const db = createTestDb();
    seedApp(db, { syncedAt: minutesAgo(60) });
    const fudo = fakeFudo([rawSale(51600, minutesAgo(5))]);
    try {
      assert.equal((await syncSales(envOf(db), false, null, { quick: true })).ordersCreated, 1);
      assert.equal((db.raw.prepare("SELECT fudo_linked_sale_id AS v FROM orders WHERE id = 'app1'").get() as { v: number | null }).v, null);
    } finally {
      fudo.restore();
    }
  });

  it("envío «sin confirmar» reciente: no se importa en esa corrida; pasada la espera se vincula", async () => {
    const db = createTestDb();
    const at = minutesAgo(2);
    seedApp(db, { sync: "skipped", fudoOrderId: null, error: UNCONFIRMED_SEND_ERROR, claimedAt: at });
    const fudo = fakeFudo([rawSale(51700, at)]);
    try {
      const r = await syncSales(envOf(db), false, null, { quick: true });
      assert.equal(r.ordersCreated, 0, "retenida");
      assert.equal(count(db, "SELECT COUNT(*) AS n FROM orders WHERE channel = 'fudo'"), 0);
      db.raw.prepare("UPDATE orders SET fudo_synced_at = ? WHERE id = 'app1'").run(minutesAgo(8).replace("Z", ".000Z"));
      const sale = rawSale(51700, minutesAgo(8));
      fudo.restore();
      const later = fakeFudo([sale]);
      try {
        await syncSales(envOf(db), false, null, { quick: true });
        assert.equal((db.raw.prepare("SELECT fudo_linked_sale_id AS v FROM orders WHERE id = 'app1'").get() as { v: number }).v, 51700);
        assert.equal(count(db, "SELECT COUNT(*) AS n FROM orders WHERE channel = 'fudo'"), 0);
      } finally {
        later.restore();
      }
    } finally {
      fudo.restore();
    }
  });

  it("envío dudoso («Puede haberse creado en Fudo»): la venta con los mismos datos se vincula", async () => {
    const db = createTestDb();
    const at = minutesAgo(3);
    seedApp(db, { sync: "skipped", fudoOrderId: null, error: "Puede haberse creado en Fudo: revisar antes de reenviar (timeout)", claimedAt: at });
    const fudo = fakeFudo([rawSale(51800, at)]);
    try {
      const r = await syncSales(envOf(db), false, null, { quick: true });
      assert.equal(r.ordersCreated, 0);
      assert.equal((db.raw.prepare("SELECT fudo_linked_sale_id AS v FROM orders WHERE id = 'app1'").get() as { v: number }).v, 51800);
    } finally {
      fudo.restore();
    }
  });

  it("una venta vinculada cancelada en Fudo se aplica al pedido por el webhook firmado, una vez por cambio", async () => {
    const db = createTestDb();
    const at = minutesAgo(5);
    seedApp(db, { syncedAt: at });
    db.raw.prepare("UPDATE orders SET fudo_linked_sale_id = 51512 WHERE id = 'app1'").run();
    const fudo = fakeFudo([rawSale(51512, at, "CANCELED")]);
    try {
      await syncSales(envOf(db), false, null, { quick: true });
      assert.deepEqual(fudo.appCalls.map((c) => [c.url, c.body]), [["http://app.test/api/integrations/fudo/status", { event: "ORDER-REJECTED", orderId: "app1" }]]);
      assert.equal(count(db, "SELECT COUNT(*) AS n FROM orders WHERE channel = 'fudo'"), 0);
      db.raw.prepare("UPDATE orders SET status = 'Cancelado' WHERE id = 'app1'").run();
      await syncSales(envOf(db), false, null, { quick: true });
      assert.equal(fudo.appCalls.length, 1, "ya cancelado: no reenvía");
    } finally {
      fudo.restore();
    }
  });

  it("venta vinculada CLOSED: se envía una vez; con la constancia fudo_cerrado no se reenvía", async () => {
    const db = createTestDb();
    const at = minutesAgo(5);
    seedApp(db, { syncedAt: at, status: "En Camino" });
    db.raw.prepare("UPDATE orders SET fudo_linked_sale_id = 51512 WHERE id = 'app1'").run();
    const fudo = fakeFudo([rawSale(51512, at, "CLOSED")]);
    try {
      await syncSales(envOf(db), false, null, { quick: true });
      assert.deepEqual(fudo.appCalls.map((c) => c.body.event), ["ORDER-CLOSED"]);
      db.raw.prepare("INSERT INTO order_events (id, order_id, event, actor) VALUES ('e1', 'app1', 'fudo_cerrado', 'fudo')").run();
      await syncSales(envOf(db), false, null, { quick: true });
      assert.equal(fudo.appCalls.length, 1);
    } finally {
      fudo.restore();
    }
  });

  it("venta vinculada anulada con el pedido ya Finalizados: la sync y la revisión de anuladas lo mandan a cancelar", async () => {
    const db = createTestDb();
    const at = minutesAgo(5);
    seedApp(db, { syncedAt: at, status: "Finalizados" });
    db.raw.prepare("UPDATE orders SET fudo_linked_sale_id = 51512 WHERE id = 'app1'").run();
    const fudo = fakeFudo([rawSale(51512, at, "CANCELED")]);
    try {
      await syncSales(envOf(db), false, null, { quick: true });
      assert.deepEqual(fudo.appCalls.map((c) => c.body.event), ["ORDER-REJECTED"]);
      assert.equal((await reviewCanceledSales(envOf(db))).appOrdersCanceled, 1);
      assert.equal(fudo.appCalls.length, 2);
    } finally {
      fudo.restore();
    }
  });

  it("la revisión de anuladas también cancela el pedido de la app vinculado", async () => {
    const db = createTestDb();
    const at = minutesAgo(60 * 24 * 10);
    seedApp(db, { syncedAt: at });
    db.raw.prepare("UPDATE orders SET fudo_linked_sale_id = 51512 WHERE id = 'app1'").run();
    const fudo = fakeFudo([rawSale(51512, at, "CANCELED")]);
    try {
      const r = await reviewCanceledSales(envOf(db));
      assert.equal(r.appOrdersCanceled, 1);
      assert.equal(fudo.appCalls[0]?.body.event, "ORDER-REJECTED");
    } finally {
      fudo.restore();
    }
  });

  it("venta que pasó a salón: la relectura de abiertas (dentro y fuera de las 48 h) destraba el pedido sin tocar total", async () => {
    const db = createTestDb();
    for (const [id, fudoId, created] of [["old", 50877, minutesAgo(60 * 24 * 4)], ["recent", 50878, minutesAgo(60)]] as const) {
      db.raw
        .prepare("INSERT INTO orders (id, status, items_desc, total_cents, channel, fudo_order_id, fudo_sale_type, fudo_sale_state, fudo_source, created_at) VALUES (?, 'Recibidos', 'x', 4070000, 'fudo', ?, 'TAKEAWAY', 'IN-COURSE', 'local', ?)")
        .run(id, fudoId, created);
    }
    const fudo = fakeFudo([
      rawSale(50877, minutesAgo(60 * 24 * 4), "CLOSED", { saleType: "EAT-IN", total: 78100 }),
      rawSale(50878, minutesAgo(60), "CLOSED", { saleType: "EAT-IN", total: 78100 }),
    ]);
    try {
      await syncSales(envOf(db));
      const rows = db.raw.prepare("SELECT id, status, fudo_sale_state, total_cents FROM orders ORDER BY id").all() as Array<Record<string, unknown>>;
      assert.deepEqual(rows.map((r) => ({ ...r })), [
        { id: "old", status: "Finalizados", fudo_sale_state: "CLOSED", total_cents: 4070000 },
        { id: "recent", status: "Finalizados", fudo_sale_state: "CLOSED", total_cents: 4070000 },
      ]);
    } finally {
      fudo.restore();
    }
  });
});

describe("candidatos a vincular", () => {
  const sale = fsale(1, "2026-12-22T21:25:00Z");
  function seed(db: ReturnType<typeof createTestDb>, id: string, sync: string, status: string, error: string | null, at: string | null) {
    db.raw.exec(`INSERT OR IGNORE INTO clients (id, name, phone) VALUES ('c1', 'Ana', '${PHONE}')`);
    db.raw
      .prepare("INSERT INTO orders (id, client_id, status, items_desc, total_cents, channel, fudo_sync_status, fudo_error, fudo_synced_at) VALUES (?, 'c1', ?, 'x', 960000, 'web', ?, ?, ?)")
      .run(id, status, sync, error, at);
  }
  const env = (db: ReturnType<typeof createTestDb>) => ({ DB: db }) as Parameters<typeof loadLinkCandidates>[0];

  it("un dudoso ya cancelado no se come la venta cargada a mano", async () => {
    const db = createTestDb();
    seed(db, "o1", "skipped", "Cancelado", "Puede haberse creado en Fudo: revisar antes de reenviar (x)", "2026-12-22T21:25:00.000Z");
    seed(db, "o2", "skipped", "Recibidos", "Puede haberse creado en Fudo: revisar antes de reenviar (x)", "2026-12-22T21:25:00.000Z");
    assert.deepEqual((await loadLinkCandidates(env(db), [sale])).map((c) => c.id), ["o2"]);
  });

  it("usa la hora del claim (fudo_synced_at), no updated_at: un toque del tablero no mueve al pedido de ventana", async () => {
    const db = createTestDb();
    seed(db, "o1", "skipped", "Recibidos", UNCONFIRMED_SEND_ERROR, "2026-12-22T21:25:00.000Z");
    db.raw.prepare("UPDATE orders SET updated_at = '2026-12-23T10:00:00.000Z' WHERE id = 'o1'").run();
    const [c] = await loadLinkCandidates(env(db), [sale]);
    assert.equal(c?.at, Date.parse("2026-12-22T21:25:00.000Z"));
    assert.equal(c?.kind, "in_flight");
  });

  it("si markSent confirma entre las dos consultas, el pedido aparece igual (una vez)", async () => {
    const db = createTestDb();
    seed(db, "o1", "skipped", "Recibidos", UNCONFIRMED_SEND_ERROR, "2026-12-22T21:25:00.000Z");
    const original = db.prepare.bind(db);
    let flipped = false;
    // Simula que markSent confirma justo después de la primera consulta.
    (db as { prepare: typeof db.prepare }).prepare = (sql: string) => {
      const stmt = original(sql);
      const bind = stmt.bind.bind(stmt);
      stmt.bind = ((...values: unknown[]) => {
        const bound = bind(...(values as never[]));
        const all = bound.all.bind(bound);
        bound.all = (async <T,>() => {
          const out = await all<T>();
          if (!flipped) {
            flipped = true;
            db.raw.prepare("UPDATE orders SET fudo_sync_status = 'sent', fudo_error = NULL, fudo_synced_at = '2026-12-22T21:25:01.000Z' WHERE id = 'o1'").run();
          }
          return out;
        }) as typeof bound.all;
        return bound;
      }) as typeof stmt.bind;
      return stmt;
    };
    const found = await loadLinkCandidates(env(db), [sale]);
    assert.ok(flipped);
    assert.deepEqual(found.map((c) => [c.id, c.kind]), [["o1", "sent"]]);
  });

  it("claimOrder guarda la hora del claim en fudo_synced_at y markSent la pisa", async () => {
    const db = createTestDb();
    db.raw.exec(`INSERT INTO clients (id, name, phone) VALUES ('c1', 'Ana', '${PHONE}')`);
    db.raw.prepare("INSERT INTO orders (id, client_id, status, items_desc, total_cents, channel, delivery_address, fudo_sync_status) VALUES ('o1', 'c1', 'Recibidos', 'x', 1000, 'web', 'Calle 1', 'pending')").run();
    const before = Date.now();
    assert.ok(await claimOrder(env(db) as never, "o1"));
    const stamp = (db.raw.prepare("SELECT fudo_synced_at AS t FROM orders WHERE id = 'o1'").get() as { t: string }).t;
    assert.ok(Date.parse(stamp) >= before - 1000);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await markSent(env(db) as never, "o1", 99);
    assert.notEqual((db.raw.prepare("SELECT fudo_synced_at AS t FROM orders WHERE id = 'o1'").get() as { t: string }).t, stamp);
  });
});

describe("relectura rotativa y parser", () => {
  it("rotatingSlice recorre todos los pedidos corrida a corrida", () => {
    const ids = Array.from({ length: 25 }, (_, i) => i);
    assert.deepEqual(rotatingSlice(ids.slice(0, 5), 10, 7), [0, 1, 2, 3, 4]);
    const seen = new Set<number>();
    for (let rotation = 0; rotation < 3; rotation++) for (const id of rotatingSlice(ids, 10, rotation)) seen.add(id);
    assert.equal(seen.size, 25, "las ventas que dan 404 no tapan a las demás");
    assert.deepEqual(rotatingSlice(ids, 10, 2), [20, 21, 22, 23, 24, 0, 1, 2, 3, 4]);
  });

  it("el id del recurso Order gana al id de la raíz del webhook", () => {
    const parsed = parseFudoWebhook({ id: 123456, name: "ORDER-CONFIRMED", resources: [{ type: "Order", id: 1606 }] }, null);
    assert.equal(parsed.fudoOrderId, 1606);
  });
});
