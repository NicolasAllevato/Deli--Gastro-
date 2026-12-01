/**
 * Scripts manuales sobre D1 (sin Supabase): el adaptador HTTP de scripts/lib/d1-http.mjs contra una "API de
 * Cloudflare" falsa que ejecuta el SQL en node:sqlite con el esquema real, y los paths PostgREST que usan
 * geocodificar-historico y backfill-fudo-lineas (filtros, like con %, offset, PATCH, embebidos).
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createTestDb, seed } from "./helpers/sqlite-d1.ts";

const { createD1HttpDatabase, createD1Rest, d1ConfigFromEnv, PROJECT_ACCOUNT_ID, DEFAULT_D1_DATABASE_ID } = await import(
  "../scripts/lib/d1-http.mjs"
);

type Call = { url: string; auth: string | null; body: { sql?: string; params?: unknown[]; batch?: Array<{ sql: string; params: unknown[] }> } };

/** Falsa API de D1: responde como api.cloudflare.com/.../d1/database/<id>/query. */
function fakeCloudflare() {
  const db = createTestDb();
  seed(db);
  const calls: Call[] = [];
  const exec = (sql: string, params: unknown[]) => {
    const st = db.raw.prepare(sql);
    if (/^\s*(select|pragma)/i.test(sql) || /returning/i.test(sql)) {
      const results = st.all(...(params as never[]));
      return { results, meta: { changes: 0 }, success: true };
    }
    return { results: [], meta: { changes: Number(st.run(...(params as never[])).changes) }, success: true };
  };
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Call["body"];
    calls.push({ url, auth: new Headers(init.headers).get("authorization"), body });
    try {
      const result = body.batch ? body.batch.map((s) => exec(s.sql, s.params)) : [exec(body.sql!, body.params ?? [])];
      return new Response(JSON.stringify({ success: true, result, errors: [] }), { status: 200 });
    } catch (e) {
      return new Response(JSON.stringify({ success: false, result: [], errors: [{ message: (e as Error).message }] }), { status: 400 });
    }
  }) as unknown as typeof fetch;
  return { db, calls, fetchImpl };
}

const cfg = (fetchImpl: typeof fetch) => ({ token: "tok", accountId: PROJECT_ACCOUNT_ID, databaseId: DEFAULT_D1_DATABASE_ID, fetchImpl });

describe("configuración del entorno", () => {
  it("exige el token y rechaza cualquier cuenta distinta de la del proyecto", () => {
    assert.throws(() => d1ConfigFromEnv({}), /CLOUDFLARE_API_TOKEN/);
    assert.throws(() => d1ConfigFromEnv({ CLOUDFLARE_API_TOKEN: "t", CLOUDFLARE_ACCOUNT_ID: "otra-cuenta" }), /cuenta del proyecto/);
    assert.deepEqual(d1ConfigFromEnv({ CLOUDFLARE_API_TOKEN: " t " }), {
      token: "t",
      accountId: "e7351dd776e005da826ba6f2a5aae4c1",
      databaseId: DEFAULT_D1_DATABASE_ID,
    });
  });

  it("el adaptador no se deja construir para otra cuenta", () => {
    assert.throws(() => createD1HttpDatabase({ token: "t", accountId: "otra", databaseId: "x" }), /no permitida/);
  });
});

describe("adaptador HTTP de D1", () => {
  it("manda el SQL con parámetros ligados a la cuenta única y devuelve filas", async () => {
    const { calls, fetchImpl } = fakeCloudflare();
    const db = createD1HttpDatabase(cfg(fetchImpl));
    const row = await db.prepare("SELECT id FROM orders WHERE id = ?").bind("o-ana-1").first<{ id: string }>();
    assert.equal(row?.id, "o-ana-1");
    assert.equal(calls[0]!.url, `https://api.cloudflare.com/client/v4/accounts/${PROJECT_ACCOUNT_ID}/d1/database/${DEFAULT_D1_DATABASE_ID}/query`);
    assert.equal(calls[0]!.auth, "Bearer tok");
    assert.deepEqual(calls[0]!.body.params, ["o-ana-1"]);
    assert.ok(!calls[0]!.body.sql!.includes("o-ana-1"), "el valor no se interpola en el SQL");
  });

  it("propaga el error de la API", async () => {
    const { fetchImpl } = fakeCloudflare();
    const db = createD1HttpDatabase(cfg(fetchImpl));
    await assert.rejects(() => db.prepare("SELECT * FROM no_existe").all(), /D1 HTTP: .*no_existe/);
  });
});

describe("rest() estilo PostgREST sobre D1 (lo que usan los scripts)", () => {
  it("geocodificar: filtra pedidos sin ubicación, pagina con offset y parchea sin pisar", async () => {
    const { db, fetchImpl } = fakeCloudflare();
    for (const n of [1, 2, 3]) {
      db.raw
        .prepare("INSERT INTO orders (id, status, items_desc, channel, fudo_sale_type, delivery_address) VALUES (?, 'Finalizados', 'x', 'fudo', 'DELIVERY', ?)")
        .run(`f${n}`, n === 3 ? "Calle 3" : null);
    }
    const rest = createD1Rest(cfg(fetchImpl));
    const filter = "channel=eq.fudo&fudo_sale_type=eq.DELIVERY&status=eq.Finalizados&delivery_lat=is.null&delivered_lat=is.null";
    const p1 = (await rest(`orders?${filter}&select=id,client_id,delivery_address&order=id.asc&limit=2&offset=0`)) as Array<{ id: string }>;
    const p2 = (await rest(`orders?${filter}&select=id,client_id,delivery_address&order=id.asc&limit=2&offset=2`)) as Array<{ id: string }>;
    assert.deepEqual(p1.map((r) => r.id), ["f1", "f2"]);
    assert.deepEqual(p2.map((r) => r.id), ["f3"]);

    await rest("orders?id=eq.f1&delivery_lat=is.null", { method: "PATCH", body: JSON.stringify({ delivery_lat: -34.6, delivery_lng: -58.4 }) });
    const f1 = db.raw.prepare("SELECT delivery_lat FROM orders WHERE id='f1'").get() as { delivery_lat: number };
    assert.equal(f1.delivery_lat, -34.6);
    // Segunda corrida: ya tiene ubicación, el filtro no coincide y no se toca.
    await rest("orders?id=eq.f1&delivery_lat=is.null", { method: "PATCH", body: JSON.stringify({ delivery_lat: 1 }) });
    assert.equal((db.raw.prepare("SELECT delivery_lat FROM orders WHERE id='f1'").get() as { delivery_lat: number }).delivery_lat, -34.6);
  });

  it("backfill: like con % (no con *) encuentra los 'Producto Fudo #' y el reemplazo de líneas converge", async () => {
    const { db, fetchImpl } = fakeCloudflare();
    db.raw
      .prepare("INSERT INTO orders (id, status, items_desc, channel, fudo_order_id) VALUES ('b1', 'Finalizados', '1x Producto Fudo #198', 'fudo', 900)")
      .run();
    db.raw.prepare("INSERT INTO order_items (id, order_id, name, qty, unit_price_cents) VALUES ('bi1', 'b1', 'Producto Fudo #198', 1, 100000)").run();
    const rest = createD1Rest(cfg(fetchImpl));
    const { replaceOrderLines } = await import("../scripts/lib/replace-order-lines.mjs");

    const found = (await rest(
      `orders?channel=eq.fudo&fudo_order_id=not.is.null&items_desc=like.${encodeURIComponent("%Producto Fudo #%")}&select=id,fudo_order_id,items_desc&order=created_at.desc&limit=1000&offset=0`,
    )) as Array<{ id: string }>;
    assert.deepEqual(found.map((o) => o.id), ["b1"]);

    await replaceOrderLines(rest, "b1", [{ order_id: "b1", name: "Muzza", qty: 1, unit_price: 1250 }]);
    const lines = db.raw.prepare("SELECT name, unit_price_cents FROM order_items WHERE order_id='b1'").all() as Array<{ name: string; unit_price_cents: number }>;
    assert.deepEqual(lines.map((l) => l.name), ["Muzza"]);
    assert.equal(lines[0]!.unit_price_cents, 125000, "pesos de la app → centavos de D1");

    await rest(`orders?id=eq.b1&channel=eq.fudo&items_desc=eq.${encodeURIComponent("1x Producto Fudo #198")}`, { method: "PATCH", body: JSON.stringify({ items_desc: "1x Muzza" }) });
    const again = (await rest(
      `orders?channel=eq.fudo&fudo_order_id=not.is.null&items_desc=like.${encodeURIComponent("%Producto Fudo #%")}&select=id&limit=1000&offset=0`,
    )) as unknown[];
    assert.equal(again.length, 0, "un pedido ya corregido no vuelve a aparecer");
  });
});
