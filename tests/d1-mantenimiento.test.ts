/**
 * Mantenimiento de D1: registro de migraciones (0035) y purga diaria de finanzas-sync.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { createTestDb } from "./helpers/sqlite-d1.ts";
import { isIdleRun } from "../src/lib/gambeta/publish.ts";

const { purgeOldData } = await import("../workers/finanzas-sync/src/purge.ts");
const worker = (await import("../workers/finanzas-sync/src/index.ts")).default;

const NOW = new Date("2026-12-01T12:00:00.000Z");
const daysAgo = (d: number): string => new Date(NOW.getTime() - d * 86_400_000).toISOString();
const count = (db: ReturnType<typeof createTestDb>, t: string): number =>
  (db.raw.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n;

describe("migración 0035 (d1_migrations)", () => {
  const sql = readFileSync(new URL("../d1/migrations/0035_registro_migraciones.sql", import.meta.url), "utf8");

  it("registra 0001 y cada archivo de d1/migrations, sin duplicar al repetirse", () => {
    const raw = new DatabaseSync(":memory:");
    raw.exec(sql);
    raw.exec(sql);
    const names = (raw.prepare("SELECT name FROM d1_migrations ORDER BY id").all() as { name: string }[]).map((r) => r.name);
    // Desde la 0036 las registra `wrangler d1 migrations apply`: la 0035 solo anota las anteriores.
    const files = readdirSync(new URL("../d1/migrations/", import.meta.url)).filter((f) => f.endsWith(".sql") && f <= "0035_zzz");
    assert.deepEqual([...names].sort(), ["0001_inicial.sql", ...files].sort());
  });

  it("usa el mismo esquema de tabla que crea wrangler", () => {
    const raw = new DatabaseSync(":memory:");
    raw.exec(sql);
    const cols = (raw.prepare("PRAGMA table_info(d1_migrations)").all() as { name: string }[]).map((c) => c.name);
    assert.deepEqual(cols, ["id", "name", "applied_at"]);
  });
});

describe("purga diaria", () => {
  it("borra lo viejo y conserva lo reciente", async () => {
    const db = createTestDb();
    const r = db.raw;
    const run = (sql: string, ...p: Array<string | number>) => r.prepare(sql).run(...p);
    run("INSERT INTO fudo_sync_runs (id, ran_at, ok) VALUES ('a', ?, 1), ('b', ?, 1), ('c', ?, 0), ('d', ?, 0), ('e', ?, 0)", daysAgo(20), daysAgo(2), daysAgo(20), daysAgo(100), daysAgo(1));
    run("INSERT INTO site_publish_runs (id, trigger, started_at) VALUES ('a', 'cron', ?), ('b', 'cron', ?)", daysAgo(20), daysAgo(1));
    run("INSERT INTO wa_turn_replies (turn_key, seq, wamid, created_at) VALUES ('k', '0', 'w', ?), ('k', '1', 'w', ?)", daysAgo(20), daysAgo(1));
    const nowS = Math.floor(NOW.getTime() / 1000);
    run("INSERT INTO bot_nonces (nonce, expires_at) VALUES ('viejo', ?), ('vigente', ?)", nowS - 10, nowS + 100);
    run("INSERT INTO orders (id, status, items_desc) VALUES ('abierto', 'Recibidos', 'x'), ('cerrado-viejo', 'Finalizados', 'x'), ('cerrado-nuevo', 'Cancelado', 'x'), ('en-curso-viejo', 'En Camino', 'x')");
    r.exec("DELETE FROM live_versions");
    run(
      `INSERT INTO live_versions (topic, version, updated_at) VALUES
        ('order:abierto', 1, ?), ('order:cerrado-viejo', 1, ?), ('order:cerrado-nuevo', 1, ?), ('order:en-curso-viejo', 1, ?),
        ('order:fantasma', 1, ?), ('orders', 5, ?)`,
      daysAgo(0), daysAgo(40), daysAgo(1), daysAgo(40), daysAgo(0), daysAgo(90),
    );
    run(`INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('u', 'u', 'u@example.com', 1, ?, ?)`, daysAgo(60), daysAgo(60));
    run(
      `INSERT INTO "session" (id, expiresAt, token, createdAt, updatedAt, userId) VALUES ('s1', ?, 't1', ?, ?, 'u'), ('s2', ?, 't2', ?, ?, 'u')`,
      daysAgo(3), daysAgo(40), daysAgo(40), new Date(NOW.getTime() + 86_400_000).toISOString(), daysAgo(1), daysAgo(1),
    );

    const { counts, errors } = await purgeOldData({ DB: db }, NOW);

    assert.deepEqual(errors, []);
    const ids = (sql: string) => (r.prepare(sql).all() as { id: string }[]).map((x) => x.id).sort();
    // ok viejo (a) y todo >90 d (d) se van; el error de 20 d (c), el ok de 2 d (b) y el error de 1 d (e) quedan.
    assert.deepEqual(ids("SELECT id FROM fudo_sync_runs"), ["b", "c", "e"]);
    assert.equal(counts.fudo_sync_runs_ok, 1);
    assert.deepEqual(ids("SELECT id FROM site_publish_runs"), ["b"]);
    assert.equal(count(db, "wa_turn_replies"), 1);
    assert.deepEqual((r.prepare("SELECT nonce FROM bot_nonces").all() as { nonce: string }[]).map((x) => x.nonce), ["vigente"]);
    assert.deepEqual(
      (r.prepare("SELECT topic FROM live_versions ORDER BY topic").all() as { topic: string }[]).map((x) => x.topic),
      ["order:abierto", "order:cerrado-nuevo", "order:en-curso-viejo", "orders"],
    );
    assert.deepEqual(ids('SELECT id FROM "session"'), ["s2"]);
  });

  it("sin binding D1 falla fuerte, y la segunda corrida no borra nada más", async () => {
    await assert.rejects(() => purgeOldData({}, NOW), /DB/);
    const db = createTestDb();
    const first = await purgeOldData({ DB: db }, NOW);
    const second = await purgeOldData({ DB: db }, NOW);
    assert.deepEqual(first.errors, []);
    assert.ok(Object.values(second.counts).every((n) => n === 0));
  });

  it("el cron diario purga y el horario hace el reporte", async () => {
    const db = createTestDb();
    db.raw.prepare("INSERT INTO bot_nonces (nonce, expires_at) VALUES ('viejo', 1)").run();
    let pending: Promise<unknown> = Promise.resolve();
    const ctx = { waitUntil: (p: Promise<unknown>) => { pending = p; } };
    await worker.scheduled({ cron: "30 7 * * *" }, { DB: db }, ctx);
    await pending;
    assert.equal(count(db, "bot_nonces"), 0);
    await worker.scheduled({ cron: "0 * * * *" }, { DB: db }, ctx);
    await pending;
    assert.equal(count(db, "reports_daily"), 2); // ayer y hoy
  });
});

describe("d1/manual/2026-12-limpieza.sql", () => {
  const sql = readFileSync(new URL("../d1/manual/2026-12-limpieza.sql", import.meta.url), "utf8");

  it("borra solo pruebas de la app, re-vincula ítems y es idempotente", () => {
    const db = createTestDb();
    const r = db.raw;
    r.exec(`
      INSERT INTO products (id, category_id, name, price_cents, fudo_id) VALUES ('p1', NULL, 'P', 100, 55);
      INSERT INTO clients (id, name, phone, source) VALUES ('c-test', 'PRUEBA · uno', '1', 'app'), ('c-fudo', 'PRUEBA · dos', '2', 'fudo'), ('c-real', 'Cliente', '3', 'app');
      INSERT INTO orders (id, client_id, status, items_desc, channel) VALUES
        ('o-test', 'c-test', 'Cancelado', 'x', 'whatsapp'), ('o-fudo', 'c-fudo', 'Finalizados', 'x', 'fudo'),
        ('7f8a3723-0b54-43ca-9ac2-b882adb79247', NULL, 'En Camino', 'x', 'web');
      INSERT INTO order_items (id, order_id, name, qty, unit_price_cents) VALUES ('i-test', 'o-test', 'a', 1, 1), ('i-fudo', 'o-fudo', 'a', 1, 1);
      INSERT INTO order_items (id, order_id, name, qty, unit_price_cents, fudo_product_id) VALUES ('i-link', 'o-fudo', 'b', 1, 1, 55), ('i-nolink', 'o-fudo', 'c', 1, 1, 99);
      INSERT INTO order_events (id, order_id, event) VALUES ('e1', 'o-test', 'x');
    `);
    r.exec(sql);
    r.exec(sql);
    const col = (q: string) => (r.prepare(q).all() as Array<Record<string, unknown>>).map((x) => Object.values(x)[0]).sort();
    assert.deepEqual(col("SELECT id FROM clients"), ["c-fudo", "c-real"]);
    assert.deepEqual(col("SELECT id FROM orders"), ["7f8a3723-0b54-43ca-9ac2-b882adb79247", "o-fudo"]);
    assert.deepEqual(col("SELECT id FROM order_items"), ["i-fudo", "i-link", "i-nolink"]);
    assert.equal(count(db, "order_events"), 0);
    assert.equal((r.prepare("SELECT product_id FROM order_items WHERE id = 'i-link'").get() as { product_id: string }).product_id, "p1");
    assert.equal((r.prepare("SELECT product_id FROM order_items WHERE id = 'i-nolink'").get() as { product_id: string | null }).product_id, null);
    assert.equal((r.prepare("SELECT status FROM orders WHERE channel = 'web'").get() as { status: string }).status, "Cancelado");
    assert.equal(r.prepare("SELECT name FROM sqlite_master WHERE name IN ('_migracion', 'products_fudo_id_idx')").all().length, 0);
  });
});

describe("publicación al sitio: corridas sin efecto", () => {
  const base = { ops: 0, ok: 0, errors: 0, pending: 0, warnings: [], errorList: [] };
  it("una corrida vacía es ociosa; con operaciones, errores o ediciones no", () => {
    assert.equal(isIdleRun("ok", base), true);
    assert.equal(isIdleRun("ok", { ...base, ops: 1, ok: 1 }), false);
    assert.equal(isIdleRun("ok", { ...base, ok: 1 }), false);
    assert.equal(isIdleRun("ok", { ...base, pending: 2 }), false);
    assert.equal(isIdleRun("con_errores", { ...base, errors: 1 }), false);
    assert.equal(isIdleRun("ok", { ...base, products: { edited: 0, removed: 0, pendingRemovals: ["x"] } }), false);
  });
});
