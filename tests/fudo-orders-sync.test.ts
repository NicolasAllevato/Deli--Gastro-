import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTestDb } from "./helpers/sqlite-d1.ts";

const { ordersAllowed, syncOrder, cronOrderIds } = await import("../workers/fudo-gateway/src/orders-sync.ts");
const { claimOrder, listRetryable, UNCONFIRMED_SEND_ERROR } = await import("../workers/fudo-gateway/src/db.ts");
const { createFudoOrder, FudoError } = await import("../workers/fudo-gateway/src/fudo.ts");
// Copia de UNMAPPED_ERROR_PREFIX (src/lib/fudo/mapping.ts, que no se puede importar sin el alias @/).
const UNMAPPED_ERROR_PREFIX = "Productos sin mapear a Fudo";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const kv = { get: async () => "token-cache", put: async () => {} };
const fudoEnv = { FUDO_API_URL: "https://fudo.test", FUDO_CLIENT_ID: "id", FUDO_CLIENT_SECRET: "s", FUDO_KV: kv };

type Db = ReturnType<typeof createTestDb>;

function seedOrder(db: Db, over: Record<string, unknown> = {}) {
  const o = { id: "o1", status: "Recibidos", channel: "web", fulfillment: "delivery", address: "Calle 1", created: new Date().toISOString(), sync: "pending", attempts: 0, ...over };
  db.raw.prepare("INSERT OR IGNORE INTO categories (id, name) VALUES ('cat', 'Pizzas')").run();
  db.raw.prepare("INSERT OR IGNORE INTO products (id, category_id, name, price_cents, is_active) VALUES ('p1', 'cat', 'Muzza', 500000, 1)").run();
  db.raw.prepare("INSERT OR IGNORE INTO fudo_product_map (product_id, fudo_product_id) VALUES ('p1', 11)").run();
  db.raw.prepare(
    "INSERT INTO orders (id, status, items_desc, total_cents, delivery_address, channel, fulfillment, created_at, fudo_sync_status, fudo_attempts) VALUES (?, ?, 'x', 500000, ?, ?, ?, ?, ?, ?)",
  ).run(o.id as string, o.status as string, o.address as string | null, o.channel as string, o.fulfillment as string, o.created as string, o.sync as string, o.attempts as number);
  db.raw.prepare("INSERT INTO order_items (id, order_id, product_id, name, qty, unit_price_cents) VALUES (?, ?, 'p1', 'Muzza', 1, 500000)").run(`i-${o.id}`, o.id as string);
}

const row = (db: Db, id = "o1") =>
  ({ ...(db.raw.prepare("SELECT fudo_sync_status AS s, fudo_error AS e, fudo_attempts AS a, fudo_order_id AS f FROM orders WHERE id = ?").get(id) as { s: string; e: string | null; a: number; f: number | null }) });

const respond = (status: number, body: unknown = {}) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });

describe("ordersAllowed (interruptor ENABLE_ORDERS)", () => {
  it("falla cerrado: ausente o distinto de 'true' = apagado", () => {
    for (const v of [undefined, "", "false", "TRUE", "1", " true"]) assert.equal(ordersAllowed({ ENABLE_ORDERS: v }, "o1"), false);
    assert.equal(ordersAllowed({ ENABLE_ORDERS: "true" }, "o1"), true);
  });
  it("apagado deja pasar solo el pedido de prueba exacto", () => {
    const env = { ENABLE_ORDERS: "false", ORDERS_TEST_ID: "o1" };
    assert.equal(ordersAllowed(env, "o1"), true);
    assert.equal(ordersAllowed(env, "o2"), false);
    assert.equal(ordersAllowed({ ORDERS_TEST_ID: "  " }, "  "), false);
  });
  it("el cron apagado sin id de prueba no consulta la lista", async () => {
    let called = 0;
    const list = async () => (called++, ["a"]);
    assert.deepEqual(await cronOrderIds({ ENABLE_ORDERS: "false" } as never, list), []);
    assert.deepEqual(await cronOrderIds({ ORDERS_TEST_ID: "t" } as never, list), ["t"]);
    assert.deepEqual(await cronOrderIds({ ENABLE_ORDERS: "true" } as never, list), ["a"]);
    assert.equal(called, 1);
  });
});

describe("syncOrder", () => {
  it("apagado devuelve disabled sin tocar el pedido ni consumir intentos", async () => {
    const db = createTestDb();
    seedOrder(db);
    let fetched = 0;
    globalThis.fetch = (async () => (fetched++, respond(200))) as never;
    assert.equal(await syncOrder({ DB: db, ENABLE_ORDERS: "false", ...fudoEnv } as never, "o1"), "disabled");
    assert.deepEqual(row(db), { s: "pending", e: null, a: 0, f: null });
    assert.equal(fetched, 0);
  });

  it("camino feliz: sent con fudo_order_id", async () => {
    const db = createTestDb();
    seedOrder(db);
    globalThis.fetch = (async () => respond(201, { order: { id: 77 } })) as never;
    assert.equal(await syncOrder({ DB: db, ENABLE_ORDERS: "true", ...fudoEnv } as never, "o1"), "sent");
    assert.deepEqual(row(db), { s: "sent", e: null, a: 1, f: 77 });
  });

  it("resultado dudoso (timeout, red, 5xx, sin id, JSON inválido) queda skipped y no se reintenta", async () => {
    const cases: Array<() => Response | Promise<Response>> = [
      () => { throw new DOMException("timeout", "TimeoutError"); },
      () => { throw new TypeError("fetch failed"); },
      () => respond(503, "caído"),
      () => respond(201, { order: {} }),
      () => respond(200, "no es json"),
    ];
    for (const c of cases) {
      const db = createTestDb();
      seedOrder(db);
      globalThis.fetch = (async () => c()) as never;
      const env = { DB: db, ENABLE_ORDERS: "true", ...fudoEnv } as never;
      assert.equal(await syncOrder(env, "o1"), "skipped");
      assert.equal(row(db).s, "skipped");
      assert.match(row(db).e!, /^Puede haberse creado en Fudo: revisar antes de reenviar \(/);
      assert.equal((db.raw.prepare("SELECT event FROM order_events WHERE order_id = 'o1'").get() as { event: string }).event, "fudo_sin_confirmar");
      assert.equal(await syncOrder(env, "o1"), "busy");
      assert.deepEqual(await listRetryable({ DB: db }, 20, Date.now() + 5 * 60_000), []);
    }
  });

  it("fallo antes de que Fudo procese (401/403/404/429) queda failed y reintentable", async () => {
    for (const status of [401, 403, 404, 429]) {
      const db = createTestDb();
      seedOrder(db);
      globalThis.fetch = (async (url: string) => (String(url).endsWith("/auth") ? respond(200, { token: "t" }) : respond(status))) as never;
      assert.equal(await syncOrder({ DB: db, ENABLE_ORDERS: "true", ...fudoEnv } as never, "o1"), "failed");
      assert.equal(row(db).s, "failed");
      assert.equal(row(db).a, 1);
    }
  });

  it("error de /auth es reintentable", async () => {
    const db = createTestDb();
    seedOrder(db);
    globalThis.fetch = (async () => { throw new TypeError("sin red"); }) as never;
    const env = { DB: db, ENABLE_ORDERS: "true", FUDO_API_URL: "https://fudo.test", FUDO_CLIENT_ID: "i", FUDO_CLIENT_SECRET: "s", FUDO_KV: { get: async () => null, put: async () => {} } } as never;
    assert.equal(await syncOrder(env, "o1"), "failed");
    assert.equal(row(db).s, "failed");
  });

  it("400/422 es permanente (skipped)", async () => {
    const db = createTestDb();
    seedOrder(db);
    globalThis.fetch = (async () => respond(422, "mal")) as never;
    assert.equal(await syncOrder({ DB: db, ENABLE_ORDERS: "true", ...fudoEnv } as never, "o1"), "skipped");
    assert.match(row(db).e!, /422/);
  });

  it("un pedido que no se puede armar queda skipped con el motivo y sin llamar a Fudo", async () => {
    const db = createTestDb();
    seedOrder(db, { address: null });
    let fetched = 0;
    globalThis.fetch = (async () => (fetched++, respond(201, { order: { id: 1 } }))) as never;
    assert.equal(await syncOrder({ DB: db, ENABLE_ORDERS: "true", ...fudoEnv } as never, "o1"), "skipped");
    assert.match(row(db).e!, /dirección/);
    assert.equal(fetched, 0);
  });

  it("si Fudo respondió con id y markSent falla dos veces: no vuelve a failed, queda el skipped del claim", async () => {
    const db = createTestDb();
    seedOrder(db);
    globalThis.fetch = (async () => respond(201, { order: { id: 5 } })) as never;
    const real = db.prepare.bind(db);
    let sentWrites = 0;
    const failing = { ...db, prepare: (sql: string) => {
      const st = real(sql);
      if (!/^UPDATE "?orders"?/i.test(sql)) return st;
      return { ...st, bind: (...v: never[]) => {
        const b = st.bind(...v);
        if (v.includes('sent' as never)) return { ...b, all: async () => { sentWrites++; throw new Error("D1 caído"); } };
        return b;
      } };
    } };
    const errors: unknown[][] = [];
    const origError = console.error;
    console.error = (...a: unknown[]) => { errors.push(a); };
    try {
      assert.equal(await syncOrder({ DB: failing, ENABLE_ORDERS: "true", ...fudoEnv } as never, "o1"), "skipped");
    } finally {
      console.error = origError;
    }
    assert.equal(sentWrites >= 2, true);
    assert.equal(row(db).s, "skipped");
    assert.equal(row(db).e, UNCONFIRMED_SEND_ERROR);
    assert.equal(errors.length, 1);
    assert.ok(errors[0].includes("o1") && errors[0].includes(5));
  });

  it("solo el pedido de prueba pasa con el interruptor apagado", async () => {
    const db = createTestDb();
    seedOrder(db, { id: "o1" });
    seedOrder(db, { id: "o2" });
    globalThis.fetch = (async () => respond(201, { order: { id: 9 } })) as never;
    const env = { DB: db, ENABLE_ORDERS: "false", ORDERS_TEST_ID: "o1", ...fudoEnv } as never;
    assert.equal(await syncOrder(env, "o2"), "disabled");
    assert.equal(await syncOrder(env, "o1"), "sent");
    assert.equal(row(db, "o2").s, "pending");
  });
});

describe("claimOrder", () => {
  it("al tomarlo lo deja skipped «sin confirmar» y exige pending/failed", async () => {
    const db = createTestDb();
    seedOrder(db);
    const claimed = await claimOrder({ DB: db }, "o1");
    assert.equal(claimed?.attempts, 1);
    assert.equal(claimed?.order.channel, "web");
    assert.deepEqual(row(db), { s: "skipped", e: UNCONFIRMED_SEND_ERROR, a: 1, f: null });
    assert.equal(await claimOrder({ DB: db }, "o1"), null);
  });

  it("no toma cancelados ni retiros, sin modificarlos", async () => {
    const db = createTestDb();
    seedOrder(db, { id: "c", status: "Cancelado" });
    seedOrder(db, { id: "r", fulfillment: "pickup", address: null });
    assert.equal(await claimOrder({ DB: db }, "c"), null);
    assert.equal(await claimOrder({ DB: db }, "r"), null);
    assert.deepEqual(row(db, "c"), { s: "pending", e: null, a: 0, f: null });
    assert.deepEqual(row(db, "r"), { s: "pending", e: null, a: 0, f: null });
  });

  it("whatsapp solo con bot_orders_fudo_enabled en true; ausente = apagado", async () => {
    const db = createTestDb();
    seedOrder(db, { id: "w", channel: "whatsapp" });
    assert.equal(await claimOrder({ DB: db }, "w"), null);
    assert.equal(row(db, "w").s, "pending");
    db.raw.prepare("INSERT INTO global_config (key, value) VALUES ('bot_orders_fudo_enabled', 'false')").run();
    assert.equal(await claimOrder({ DB: db }, "w"), null);
    db.raw.prepare("UPDATE global_config SET value = 'true' WHERE key = 'bot_orders_fudo_enabled'").run();
    assert.notEqual(await claimOrder({ DB: db }, "w"), null);
  });

  it("whatsapp con el valor guardado como cadena JSON también cuenta", async () => {
    const db = createTestDb();
    seedOrder(db, { id: "w", channel: "whatsapp" });
    db.raw.prepare("INSERT INTO global_config (key, value) VALUES ('bot_orders_fudo_enabled', '\"true\"')").run();
    assert.notEqual(await claimOrder({ DB: db }, "w"), null);
  });
});

describe("listRetryable (antigüedad y cancelados)", () => {
  const now = Date.parse("2026-10-20T14:50:00.000Z");
  it("ignora inmediatos de más de 2 h, programados vencidos hace más de 2 h y cancelados", async () => {
    const db = createTestDb();
    seedOrder(db, { id: "nuevo", created: "2026-10-20T14:00:00.000Z" });
    seedOrder(db, { id: "viejo", created: "2026-10-20T12:30:00.000Z" });
    seedOrder(db, { id: "cancelado", created: "2026-10-20T14:00:00.000Z", status: "Cancelado" });
    seedOrder(db, { id: "prog-ok", created: "2026-10-19T10:00:00.000Z" });
    seedOrder(db, { id: "prog-viejo", created: "2026-10-19T10:00:00.000Z" });
    db.raw.prepare("UPDATE orders SET scheduled_for = '2026-10-20T15:00:00.000Z' WHERE id = 'prog-ok'").run();
    db.raw.prepare("UPDATE orders SET scheduled_for = '2026-10-20T12:00:00.000Z' WHERE id = 'prog-viejo'").run();
    assert.deepEqual((await listRetryable({ DB: db }, 20, now)).sort(), ["nuevo", "prog-ok"]);
  });
});

describe("createFudoOrder", () => {
  it("FudoError conserva .permanent/.status y suma .uncertain", () => {
    const e = new FudoError("x", 400, true);
    assert.deepEqual([e.permanent, e.status, e.uncertain], [true, 400, false]);
  });
  it("envía con timeout (signal) y devuelve el id", async () => {
    let signal: AbortSignal | null | undefined;
    globalThis.fetch = (async (_u: string, init: RequestInit) => ((signal = init.signal), respond(201, { order: { id: 3 } }))) as never;
    assert.equal(await createFudoOrder(fudoEnv as never, { order: {} } as never), 3);
    assert.ok(signal);
  });
});

describe("la reposición por mapeo no alcanza los skipped dudosos", () => {
  it("ningún mensaje de esta vía empieza con el prefijo de «sin mapear»", () => {
    for (const m of [UNCONFIRMED_SEND_ERROR, "Puede haberse creado en Fudo: revisar antes de reenviar (x)", "Opciones sin mapear a Fudo: Carne"]) {
      assert.equal(m.startsWith(UNMAPPED_ERROR_PREFIX), false);
    }
  });
});

describe("listRetryable con pedidos del bot", () => {
  it("con el interruptor del bot apagado no ocupan el cupo; prendido, entran", async () => {
    const db = createTestDb();
    const created = new Date(Date.now() - 5 * 60_000).toISOString();
    seedOrder(db, { id: "w", channel: "whatsapp", created });
    seedOrder(db, { id: "o1", created });
    assert.deepEqual(await listRetryable({ DB: db }), ["o1"]);
    db.raw.prepare("INSERT INTO global_config (key, value) VALUES ('bot_orders_fudo_enabled', 'true')").run();
    assert.deepEqual((await listRetryable({ DB: db })).sort(), ["o1", "w"]);
  });
});
