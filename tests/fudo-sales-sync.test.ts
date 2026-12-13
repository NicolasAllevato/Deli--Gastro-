import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createTestDb } from "./helpers/sqlite-d1.ts";
import "./helpers/alias.ts";

const sales = await import("../src/lib/data/fudo-sales.ts");
type GatewayCall = { method: string; path: string; body: unknown };
type GatewayResult = Awaited<ReturnType<import("../src/lib/data/fudo-sales.ts").FudoWriteGateway>>;

const admin = { kind: "admin", userId: "u-admin" } as const;
const cliente = { kind: "cliente", userId: "u-cli" } as const;
const repartidor = { kind: "repartidor", userId: "u-rep" } as const;
const ORDER = "7b0c3c55-1111-4222-8333-444455556666";

function gateway(handler: (c: GatewayCall) => GatewayResult) {
  const calls: GatewayCall[] = [];
  const gw = async (method: "POST" | "PATCH", path: string, body: unknown) => {
    const c = { method, path, body };
    calls.push(c);
    return handler(c);
  };
  return { gw, calls };
}

const okSale = (c: GatewayCall): GatewayResult =>
  c.path === "/sales"
    ? { ok: true, status: 201, data: { saleId: 99, partial: false, linesCreated: 2, failedLines: [], existing: false } }
    : c.path === "/payments"
      ? { ok: true, status: 201, data: { paymentId: 5 } }
      : { ok: true, status: 200, data: {} };

let db: ReturnType<typeof createTestDb>;

function seed(opts: { channel?: string; fudoOrderId?: number | null; status?: string; mapSecond?: boolean; address?: string | null } = {}) {
  db.raw.exec(`
    INSERT INTO clients (id, name, phone) VALUES ('c1', 'Ana', '11 2233-4455');
    INSERT INTO products (id, name, price_cents) VALUES ('p1', 'Muzza', 150000), ('p2', 'Coca', 90000);
    INSERT INTO fudo_product_map (product_id, fudo_product_id) VALUES ('p1', 10);
    INSERT INTO fudo_payment_map (payment_method, fudo_payment_method_id) VALUES ('Efectivo', 3);
  `);
  if (opts.mapSecond !== false) db.raw.exec("UPDATE products SET fudo_id = 11 WHERE id = 'p2'");
  db.raw
    .prepare(
      "INSERT INTO orders (id, client_id, status, items_desc, total_cents, delivery_address, payment_method, channel, fudo_order_id) VALUES (?, 'c1', ?, 'x', 390000, ?, 'Efectivo', ?, ?)",
    )
    .run(ORDER, opts.status ?? "En Preparación", opts.address === undefined ? "Calle 1 123" : opts.address, opts.channel ?? "web", opts.fudoOrderId ?? null);
  db.raw.exec(`
    INSERT INTO order_items (id, order_id, product_id, name, qty, unit_price_cents) VALUES
      ('i1', '${ORDER}', 'p1', 'Muzza', 2, 150000), ('i2', '${ORDER}', 'p2', 'Coca', 1, 90000);
  `);
}

const order = () =>
  db.raw.prepare("SELECT fudo_sale_id, fudo_sale_sync, fudo_sale_error, fudo_sale_paid_at, fudo_sale_closed_at, fudo_sale_canceled_at FROM orders WHERE id = ?").get(ORDER) as Record<string, unknown>;
const audits = () =>
  (db.raw.prepare("SELECT operation, ok, fudo_id, actor FROM fudo_writes ORDER BY created_at, rowid").all() as Array<Record<string, unknown>>).map((r) => ({ ...r }));

describe("ventas en Fudo al confirmar un pedido", () => {
  beforeEach(() => {
    db = createTestDb();
  });

  it("un pedido que va por la API de integraciones (fudo_sync_status) no crea además una venta", async () => {
    seed();
    db.raw.prepare("UPDATE orders SET fudo_sync_status = 'pending' WHERE id = ?").run(ORDER);
    const { gw, calls } = gateway(okSale);
    assert.equal((await sales.pushOrderSale(db, admin, gw, ORDER)).result, "skipped");
    assert.equal(calls.length, 0);
  });

  it("solo el staff puede sincronizar (cliente y repartidor → Forbidden)", async () => {
    seed();
    const { gw, calls } = gateway(okSale);
    await assert.rejects(() => sales.pushOrderSale(db, cliente, gw, ORDER), /No autorizado/);
    await assert.rejects(() => sales.pushOrderSale(db, repartidor, gw, ORDER), /No autorizado/);
    await assert.rejects(() => sales.listPendingSales(db, cliente), /No autorizado/);
    await assert.rejects(() => sales.onOrderStatusChange(db, repartidor, gw, ORDER, "Finalizados"), /No autorizado/);
    assert.equal(calls.length, 0);
  });

  it("crea la venta con líneas mapeadas, delivery con dirección y teléfono, y la audita", async () => {
    seed();
    const { gw, calls } = gateway(okSale);
    const r = await sales.pushOrderSale(db, admin, gw, ORDER);
    assert.equal(r.result, "sent");
    assert.equal(calls.length, 1);
    const body = calls[0].body as { externalId: string; lines: unknown[]; delivery: { address: string; phone: string } };
    assert.equal(body.externalId, ORDER);
    assert.deepEqual(body.lines, [
      { fudoProductId: 10, quantity: 2, price: 1500, comment: null },
      { fudoProductId: 11, quantity: 1, price: 900, comment: null },
    ]);
    assert.deepEqual(body.delivery, { address: "Calle 1 123", phone: "11 2233-4455" });
    assert.equal(order().fudo_sale_id, 99);
    assert.equal(order().fudo_sale_sync, "sent");
    assert.deepEqual(audits(), [{ operation: "create_sale", ok: 1, fudo_id: 99, actor: "admin:u-admin" }]);
  });

  it("es idempotente: nunca crea dos ventas para un pedido", async () => {
    seed();
    const { gw, calls } = gateway(okSale);
    await sales.pushOrderSale(db, admin, gw, ORDER);
    const again = await sales.pushOrderSale(db, admin, gw, ORDER);
    assert.equal(again.result, "skipped");
    assert.equal(calls.length, 1);
  });

  it("dos confirmaciones simultáneas generan una sola llamada", async () => {
    seed();
    const { gw, calls } = gateway(okSale);
    const [a, b] = await Promise.all([sales.pushOrderSale(db, admin, gw, ORDER), sales.pushOrderSale(db, admin, gw, ORDER)]);
    assert.deepEqual([a.result, b.result].sort(), ["sent", "skipped"]);
    assert.equal(calls.length, 1);
  });

  it("no re-envía pedidos que vinieron de Fudo", async () => {
    seed({ channel: "fudo" });
    const { gw, calls } = gateway(okSale);
    assert.equal((await sales.pushOrderSale(db, admin, gw, ORDER)).result, "skipped");
    db = createTestDb();
    seed({ fudoOrderId: 1234 });
    assert.equal((await sales.pushOrderSale(db, admin, gw, ORDER)).result, "skipped");
    assert.equal(calls.length, 0);
  });

  it("pedidos del bot (canal whatsapp) no crean venta salvo bot_orders_fudo_enabled = true", async () => {
    seed({ channel: "whatsapp" });
    const { gw, calls } = gateway(okSale);
    assert.equal((await sales.pushOrderSale(db, admin, gw, ORDER)).result, "skipped");
    db.raw.exec("INSERT INTO global_config (key, value) VALUES ('bot_orders_fudo_enabled', 'false')");
    assert.equal((await sales.pushOrderSale(db, admin, gw, ORDER)).result, "skipped");
    assert.equal(calls.length, 0);
    db.raw.exec("UPDATE global_config SET value = 'true' WHERE key = 'bot_orders_fudo_enabled'");
    assert.equal((await sales.pushOrderSale(db, admin, gw, ORDER)).result, "sent");
    assert.equal(calls.length, 1);
  });

  it("con escrituras apagadas el pedido queda pendiente (sin tirar) y aparece en el admin", async () => {
    seed();
    const { gw } = gateway(() => ({ ok: false, status: 403, error: "Escrituras en Fudo deshabilitadas.", code: "WRITES_DISABLED" }));
    const r = await sales.pushOrderSale(db, admin, gw, ORDER);
    assert.equal(r.result, "pending");
    assert.equal(order().fudo_sale_sync, "pending");
    assert.match(String(order().fudo_sale_error), /deshabilitadas/);
    assert.deepEqual(audits().map((a) => a.ok), [0]);
    const pending = await sales.listPendingSales(db, admin);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].id, ORDER);
  });

  it("si el gateway tira, el pedido queda pendiente", async () => {
    seed();
    const gw = async () => {
      throw new Error("red caída");
    };
    assert.equal((await sales.pushOrderSale(db, admin, gw, ORDER)).result, "pending");
    assert.equal(order().fudo_sale_sync, "pending");
  });

  it("producto sin mapear: no llama a Fudo y queda pendiente con el motivo", async () => {
    seed({ mapSecond: false });
    const { gw, calls } = gateway(okSale);
    const r = await sales.pushOrderSale(db, admin, gw, ORDER);
    assert.equal(r.result, "pending");
    assert.match(String(order().fudo_sale_error), /Coca/);
    assert.equal(calls.length, 0);
  });

  it("el reintento manda la venta que había quedado pendiente", async () => {
    seed();
    const off = gateway(() => ({ ok: false, status: 502, error: "Fudo no respondió" }));
    await sales.pushOrderSale(db, admin, off.gw, ORDER);
    const on = gateway(okSale);
    const r = await sales.retryOrderSale(db, admin, on.gw, ORDER);
    assert.equal(r.result, "sent");
    assert.equal(order().fudo_sale_id, 99);
    assert.equal((await sales.listPendingSales(db, admin)).length, 0);
  });

  it("venta parcial queda marcada para revisar", async () => {
    seed();
    const { gw } = gateway(() => ({ ok: true, status: 201, data: { saleId: 99, partial: true, linesCreated: 1, failedLines: [1], existing: false } }));
    assert.equal((await sales.pushOrderSale(db, admin, gw, ORDER)).result, "partial");
    assert.equal(order().fudo_sale_sync, "partial");
  });

  it("al finalizar registra el pago con el medio mapeado y cierra la venta (una sola vez)", async () => {
    seed();
    const { gw, calls } = gateway(okSale);
    await sales.pushOrderSale(db, admin, gw, ORDER);
    db.raw.exec(`UPDATE orders SET status = 'Finalizados' WHERE id = '${ORDER}'`);
    await sales.onOrderStatusChange(db, admin, gw, ORDER, "Finalizados");
    await sales.onOrderStatusChange(db, admin, gw, ORDER, "Finalizados");
    const pay = calls.filter((c) => c.path === "/payments");
    assert.equal(pay.length, 1);
    assert.deepEqual(pay[0].body, { saleId: 99, paymentMethodId: 3, amount: 3900 });
    const close = calls.filter((c) => c.path === "/sales/99/state");
    assert.deepEqual(close.map((c) => c.body), [{ state: "CLOSED" }]);
    assert.ok(order().fudo_sale_paid_at);
    assert.ok(order().fudo_sale_closed_at);
  });

  it("al cancelar anula la venta en Fudo", async () => {
    seed();
    const { gw, calls } = gateway(okSale);
    await sales.pushOrderSale(db, admin, gw, ORDER);
    await sales.onOrderStatusChange(db, admin, gw, ORDER, "Cancelado");
    assert.deepEqual(calls.at(-1), { method: "PATCH", path: "/sales/99/state", body: { state: "CANCELED" } });
    assert.ok(order().fudo_sale_canceled_at);
    assert.deepEqual(audits().map((a) => a.operation), ["create_sale", "cancel_sale"]);
  });

  it("si falla la anulación se puede volver a intentar", async () => {
    seed();
    const ok = gateway(okSale);
    await sales.pushOrderSale(db, admin, ok.gw, ORDER);
    const bad = gateway(() => ({ ok: false, status: 502, error: "x" }));
    await sales.onOrderStatusChange(db, admin, bad.gw, ORDER, "Cancelado");
    assert.equal(order().fudo_sale_canceled_at, null);
    assert.match(String(order().fudo_sale_error), /anular/i);
  });

  it("confirmar (En Preparación) dispara la creación", async () => {
    seed();
    const { gw, calls } = gateway(okSale);
    await sales.onOrderStatusChange(db, admin, gw, ORDER, "En Preparación");
    assert.equal(calls[0].path, "/sales");
  });

  it("pago con resultado incierto (timeout/5xx): no libera el cobro para no duplicarlo", async () => {
    seed();
    const ok = gateway(okSale);
    await sales.pushOrderSale(db, admin, ok.gw, ORDER);
    db.raw.exec(`UPDATE orders SET status = 'Finalizados' WHERE id = '${ORDER}'`);
    const flaky = gateway((c) => (c.path === "/payments" ? { ok: false, status: 0, error: "timeout" } : okSale(c)));
    await sales.onOrderStatusChange(db, admin, flaky.gw, ORDER, "Finalizados");
    assert.ok(order().fudo_sale_paid_at, "el pago incierto queda tomado");
    assert.match(String(order().fudo_sale_error), /verificar/i);
    assert.equal(flaky.calls.filter((c) => c.path === "/sales/99/state").length, 0, "no cierra sin pago confirmado");
    assert.ok((await sales.listPendingSales(db, admin)).some((p) => p.id === ORDER));
    const again = gateway(okSale);
    await sales.retryOrderSale(db, admin, again.gw, ORDER);
    assert.equal(again.calls.filter((c) => c.path === "/payments").length, 0);
  });

  it("pago rechazado de forma definitiva (escrituras apagadas) sí se puede reintentar", async () => {
    seed();
    await sales.pushOrderSale(db, admin, gateway(okSale).gw, ORDER);
    db.raw.exec(`UPDATE orders SET status = 'Finalizados' WHERE id = '${ORDER}'`);
    const off = gateway((c) => (c.path === "/payments" ? { ok: false, status: 403, error: "off", code: "WRITES_DISABLED" } : okSale(c)));
    await sales.onOrderStatusChange(db, admin, off.gw, ORDER, "Finalizados");
    assert.equal(order().fudo_sale_paid_at, null);
    const on = gateway(okSale);
    await sales.retryOrderSale(db, admin, on.gw, ORDER);
    assert.equal(on.calls.filter((c) => c.path === "/payments").length, 1);
    assert.ok(order().fudo_sale_closed_at);
  });

  it("finalizar sin haber pasado por En Preparación igual crea la venta y la cobra", async () => {
    seed({ status: "Finalizados" });
    const { gw, calls } = gateway(okSale);
    await sales.onOrderStatusChange(db, admin, gw, ORDER, "Finalizados");
    assert.deepEqual(calls.map((c) => c.path), ["/sales", "/payments", "/sales/99/state"]);
  });

  it("si el pedido se canceló mientras se creaba la venta, la anula", async () => {
    seed();
    const { gw, calls } = gateway((c) => {
      if (c.path === "/sales") db.raw.exec(`UPDATE orders SET status = 'Cancelado' WHERE id = '${ORDER}'`);
      return okSale(c);
    });
    await sales.pushOrderSale(db, admin, gw, ORDER);
    assert.deepEqual(calls.at(-1), { method: "PATCH", path: "/sales/99/state", body: { state: "CANCELED" } });
    assert.ok(order().fudo_sale_canceled_at);
  });

  it("pedido de retiro: sin datos de delivery", async () => {
    seed({ address: null });
    const { gw, calls } = gateway(okSale);
    await sales.pushOrderSale(db, admin, gw, ORDER);
    assert.equal((calls[0].body as { delivery: unknown }).delivery, null);
  });
});

describe("syncSales (importador de ventas) contra D1 de prueba", async () => {
  const { syncSales } = await import("../workers/fudo-gateway/src/sales-sync.ts");

  const sale = (id: number, state: string, createdAt: string, extra: Record<string, unknown> = {}) => ({
    type: "Sale",
    id: String(id),
    attributes: { createdAt, total: 1000, saleType: "TAKEAWAY", saleState: state, comment: null, ...extra },
    relationships: { customer: { data: null }, items: { data: [] }, payments: { data: [] } },
  });

  const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString().slice(0, 19) + "Z";

  /** Fudo falso: listado por `createdAt` (se mira solo el límite inferior) y venta por id. */
  function fakeFudo(all: Array<ReturnType<typeof sale>>) {
    const urls: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
      const byId = /\/sales\/(\d+)\?/.exec(url);
      if (byId) {
        const found = all.find((s) => s.id === byId[1]);
        return found ? json({ data: found, included: [] }) : new Response("{}", { status: 404 });
      }
      if (url.includes("/sales?")) {
        const from = /gte\.([0-9T:-]+)/.exec(url)?.[1] ?? "";
        const type = /saleType\]=eq\.(\S+?)&/.exec(url)?.[1];
        return json({ data: all.filter((s) => s.attributes.createdAt.slice(0, 19) >= from && s.attributes.saleType === type), included: [] });
      }
      return json({ data: [] });
    }) as typeof fetch;
    return { urls, restore: () => { globalThis.fetch = original; } };
  }

  const kv = { get: async () => "token", put: async () => undefined } as never;
  const envOf = (db: ReturnType<typeof createTestDb>) =>
    ({
      DB: db, FUDO_KV: kv, FUDO_API_URL: "http://x", FUDO_AUTH_URL: "http://x/auth", FUDO_PUBLIC_API_URL: "http://fudo.test",
      FUDO_API_KEY: "k", FUDO_API_SECRET: "s", FUDO_CLIENT_ID: "c", FUDO_CLIENT_SECRET: "s",
    }) as Parameters<typeof syncSales>[0];

  const seedOrder = (db: ReturnType<typeof createTestDb>, id: string, fudoId: number, status: string, createdAt: string, state: string) =>
    db.raw
      .prepare("INSERT INTO orders (id, status, items_desc, total_cents, channel, fudo_order_id, fudo_sale_type, fudo_sale_state, fudo_source, created_at) VALUES (?, ?, 'x', 100000, 'fudo', ?, 'TAKEAWAY', ?, 'local', ?)")
      .run(id, status, fudoId, state, createdAt);
  const status = (db: ReturnType<typeof createTestDb>, id: string) => ({ ...(db.raw.prepare("SELECT status, fudo_sale_state FROM orders WHERE id = ?").get(id) as Record<string, string>) });
  const liveVersion = (db: ReturnType<typeof createTestDb>) => (db.raw.prepare("SELECT COALESCE(SUM(version),0) AS v FROM live_versions").get() as { v: number }).v;

  it("corrida rápida: ventana de 6 h, sin releer pedidos abiertos viejos", async () => {
    const db = createTestDb();
    seedOrder(db, "old", 900, "En Preparación", hoursAgo(72), "IN-COURSE");
    const fudo = fakeFudo([sale(900, "CLOSED", hoursAgo(72)), sale(901, "CLOSED", hoursAgo(1)), sale(902, "CLOSED", hoursAgo(10))]);
    try {
      const r = await syncSales(envOf(db), false, null, { quick: true });
      assert.equal(r.salesSeen, 1, "solo la de hace 1 h entra en 6 h");
      assert.ok(!fudo.urls.some((u) => /\/sales\/900\?/.test(u)));
      assert.equal(status(db, "old").status, "En Preparación");
    } finally {
      fudo.restore();
    }
  });

  it("corrida completa: relee por id los abiertos fuera de las 48 h y los cierra", async () => {
    const db = createTestDb();
    seedOrder(db, "old", 900, "En Preparación", hoursAgo(72), "IN-COURSE");
    seedOrder(db, "done", 903, "Finalizados", hoursAgo(80), "CLOSED");
    const fudo = fakeFudo([sale(900, "CLOSED", hoursAgo(72)), sale(903, "CLOSED", hoursAgo(80))]);
    try {
      await syncSales(envOf(db));
      assert.deepEqual(status(db, "old"), { status: "Finalizados", fudo_sale_state: "CLOSED" });
      assert.ok(!fudo.urls.some((u) => /\/sales\/903\?/.test(u)), "los pedidos finales no se releen");
    } finally {
      fudo.restore();
    }
  });

  it("una venta vieja que Fudo no devuelve no frena a las demás", async () => {
    const db = createTestDb();
    seedOrder(db, "gone", 910, "Recibidos", hoursAgo(90), "IN-COURSE");
    seedOrder(db, "old", 900, "En Preparación", hoursAgo(72), "IN-COURSE");
    const fudo = fakeFudo([sale(900, "CLOSED", hoursAgo(72))]);
    try {
      await syncSales(envOf(db));
      assert.equal(status(db, "old").status, "Finalizados");
      assert.equal(status(db, "gone").status, "Recibidos");
    } finally {
      fudo.restore();
    }
  });

  it("venta cerrada y anulada después: el pedido pasa a Cancelado", async () => {
    const db = createTestDb();
    seedOrder(db, "o1", 920, "Finalizados", hoursAgo(2), "CLOSED");
    const fudo = fakeFudo([sale(920, "CANCELED", hoursAgo(2))]);
    try {
      await syncSales(envOf(db), false, null, { quick: true });
      assert.deepEqual(status(db, "o1"), { status: "Cancelado", fudo_sale_state: "CANCELED" });
    } finally {
      fudo.restore();
    }
  });

  it("no inserta de nuevo la venta que la app creó en Fudo (orders.fudo_sale_id)", async () => {
    const db = createTestDb();
    db.raw.prepare("INSERT INTO orders (id, status, items_desc, total_cents, channel, fudo_sale_id) VALUES ('app1', 'En Preparación', 'x', 1000, 'web', 930)").run();
    const fudo = fakeFudo([sale(930, "IN-COURSE", hoursAgo(1)), sale(931, "IN-COURSE", hoursAgo(1))]);
    try {
      const r = await syncSales(envOf(db), false, null, { quick: true });
      assert.equal(r.ordersCreated, 1);
      assert.equal((db.raw.prepare("SELECT COUNT(*) AS n FROM orders WHERE fudo_order_id = 930").get() as { n: number }).n, 0);
      assert.equal((db.raw.prepare("SELECT COUNT(*) AS n FROM orders WHERE fudo_order_id = 931").get() as { n: number }).n, 1);
    } finally {
      fudo.restore();
    }
  });

  it("dos corridas seguidas sin cambios no duplican ni escriben (no dispara el aviso en vivo)", async () => {
    const db = createTestDb();
    const fudo = fakeFudo([sale(940, "CLOSED", hoursAgo(1))]);
    try {
      await syncSales(envOf(db), false, null, { quick: true });
      const after = liveVersion(db);
      const orders = (db.raw.prepare("SELECT COUNT(*) AS n FROM orders").get() as { n: number }).n;
      await syncSales(envOf(db), false, null, { quick: true });
      await syncSales(envOf(db));
      assert.equal((db.raw.prepare("SELECT COUNT(*) AS n FROM orders").get() as { n: number }).n, orders);
      assert.equal(orders, 1);
      assert.equal(liveVersion(db), after, "sin cambios no hubo INSERT ni UPDATE sobre orders");
    } finally {
      fudo.restore();
    }
  });
});
