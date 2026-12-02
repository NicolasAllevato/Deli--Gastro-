/**
 * Registro de corridas de crons (cron_runs, migración 0034): encuestas-cron, finanzas-sync y purga.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTestDb } from "./helpers/sqlite-d1.ts";
import { lastOkRunAt, lastRunPerJob, recordCronRun } from "../src/lib/data/cron-runs.ts";

const { daysToSync, syncDailyReport } = await import("../workers/finanzas-sync/src/report.ts");
const { purgeOldData } = await import("../workers/finanzas-sync/src/purge.ts");
const finanzas = (await import("../workers/finanzas-sync/src/index.ts")).default;
const encuestas = (await import("../workers/encuestas-cron/src/index.ts")).default;
const { processedOf, statusOf } = await import("../workers/encuestas-cron/src/index.ts");

const ctxOf = (set: (p: Promise<unknown>) => void) => ({ waitUntil: set });
type Db = ReturnType<typeof createTestDb>;
const runs = (db: Db) => db.raw.prepare("SELECT job, ok, processed, error FROM cron_runs ORDER BY ran_at, job").all() as Array<{ job: string; ok: number; processed: number | null; error: string | null }>;

describe("recordCronRun / lastRunPerJob", () => {
  it("guarda ok y error, y devuelve la última de cada job y su último error", async () => {
    const db = createTestDb();
    await recordCronRun(db, { worker: "w", job: "a", ok: false, error: "boom" }, new Date("2026-12-01T10:00:00Z"));
    await recordCronRun(db, { worker: "w", job: "a", ok: true, processed: 3, detail: { sent: 3 } }, new Date("2026-12-01T11:00:00Z"));
    await recordCronRun(db, { worker: "w", job: "b", ok: true }, new Date("2026-12-01T09:00:00Z"));
    const { last, lastFailures } = await lastRunPerJob(db);
    assert.deepEqual(last.map((r) => [r.job, r.ok, r.processed]), [["a", true, 3], ["b", true, null]]);
    assert.deepEqual(lastFailures.map((r) => [r.job, r.error]), [["a", "boom"]]);
    assert.equal(await lastOkRunAt(db, "a"), "2026-12-01T11:00:00.000Z");
    assert.equal(await lastOkRunAt(db, "nada"), null);
  });

  it("registrar nunca lanza: tabla inexistente o sin binding devuelve false", async () => {
    const db = createTestDb();
    db.raw.exec("DROP TABLE cron_runs");
    const origError = console.error;
    console.error = () => {};
    try {
      assert.equal(await recordCronRun(db, { worker: "w", job: "a", ok: true }), false);
    } finally {
      console.error = origError;
    }
    assert.equal(await recordCronRun(undefined, { worker: "w", job: "a", ok: true }), false);
    assert.equal(await lastOkRunAt(db, "a"), null);
  });
});

describe("finanzas-sync: recuperación y registro", () => {
  it("daysToSync: sin marca ayer+hoy; con marca vieja, todos los días pendientes (tope 31)", () => {
    const now = new Date("2026-12-10T05:00:00Z");
    const fmt = (ds: Date[]) => ds.map((d) => d.toISOString().slice(0, 10));
    assert.deepEqual(fmt(daysToSync(now, null)), ["2026-12-09", "2026-12-10"]);
    assert.deepEqual(fmt(daysToSync(now, "2026-12-10T04:00:00Z")), ["2026-12-09", "2026-12-10"]);
    assert.deepEqual(fmt(daysToSync(now, "2026-12-06T23:00:00Z")), ["2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"]);
    assert.equal(daysToSync(now, "2026-01-01T00:00:00Z").length, 32);
  });

  it("tras una caída de días, la próxima corrida recalcula los días perdidos", async () => {
    const db = createTestDb();
    db.raw.prepare("INSERT INTO orders (id, status, items_desc, total_cents, created_at) VALUES ('o1', 'Finalizados', 'x', 5000, '2026-12-07T15:00:00.000Z')").run();
    await recordCronRun(db, { worker: "finanzas-sync", job: "reporte-diario", ok: true }, new Date("2026-12-07T10:00:00Z"));
    const days = await syncDailyReport({ DB: db }, new Date("2026-12-10T05:00:00Z"));
    assert.equal(days, 4);
    const row = db.raw.prepare("SELECT total_income_cents AS c FROM reports_daily WHERE report_date = '2026-12-07'").get() as { c: number };
    assert.equal(row.c, 5000);
  });

  it("el cron registra la corrida OK y la fallida (sin perder el error)", async () => {
    const db = createTestDb();
    let pending: Promise<unknown> = Promise.resolve();
    await finanzas.scheduled({ cron: "0 * * * *" }, { DB: db }, ctxOf((p) => { pending = p; }));
    await pending;
    assert.deepEqual(runs(db).map((r) => [r.job, r.ok]), [["reporte-diario", 1]]);

    db.raw.exec("DROP TABLE reports_daily");
    const origError = console.error;
    console.error = () => {};
    try {
      await finanzas.scheduled({ cron: "0 * * * *" }, { DB: db }, ctxOf((p) => { pending = p; }));
      await assert.rejects(() => pending);
    } finally {
      console.error = origError;
    }
    const last = runs(db).at(-1)!;
    assert.equal(last.ok, 0);
    assert.match(String(last.error), /reports_daily/);
  });

  it("la purga registra su corrida y limpia cron_runs (ok > 30 d, todo > 90 d)", async () => {
    const db = createTestDb();
    const now = new Date("2026-12-01T12:00:00Z");
    for (const [job, ok, ran] of [["a", 1, "2026-10-01T00:00:00Z"], ["a", 1, "2026-11-25T00:00:00Z"], ["a", 0, "2026-11-01T00:00:00Z"], ["a", 0, "2026-08-01T00:00:00Z"]] as const) {
      await recordCronRun(db, { worker: "w", job, ok: ok === 1 }, new Date(ran));
    }
    const { counts } = await purgeOldData({ DB: db }, now);
    assert.equal(counts.cron_runs_ok, 1);
    assert.equal(counts.cron_runs_viejas, 1);
    assert.equal((db.raw.prepare("SELECT count(*) AS n FROM cron_runs").get() as { n: number }).n, 2);

    let pending: Promise<unknown> = Promise.resolve();
    await finanzas.scheduled({ cron: "30 7 * * *" }, { DB: db }, ctxOf((p) => { pending = p; }));
    await pending;
    assert.ok(runs(db).some((r) => r.job === "purga" && r.ok === 1));
  });
});

describe("encuestas-cron: registro de cada ejecución", () => {
  it("helpers: encuestas enviadas y status HTTP del error", () => {
    assert.equal(processedOf({ sent: 4, skipped: 0 }), 4);
    assert.equal(processedOf({ skipped: "sin_clave" }), null);
    assert.equal(processedOf("texto"), null);
    assert.equal(statusOf("La app respondió 502: bad gateway"), 502);
    assert.equal(statusOf("timeout"), null);
  });

  it("registra ok con enviadas y error con status, aunque una tarea falle", async () => {
    const db = createTestDb();
    const original = globalThis.fetch;
    globalThis.fetch = (async (url: string) => {
      if (String(url).includes("surveys")) return new Response(JSON.stringify({ sent: 2, skipped: 0, failed: 0, outsideWindow: false }), { status: 200 });
      if (String(url).includes("sitio-publish")) return new Response("boom", { status: 502 });
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const origLog = console.log;
    const origError = console.error;
    console.log = () => {};
    console.error = () => {};
    let pending: Promise<unknown> = Promise.resolve();
    try {
      await encuestas.scheduled({}, { BASE_URL: "https://app.example.com", CRON_SECRET: "s", DB: db }, ctxOf((p) => { pending = p; }));
      await pending;
    } finally {
      globalThis.fetch = original;
      console.log = origLog;
      console.error = origError;
    }
    const byJob = Object.fromEntries(runs(db).map((r) => [r.job, r]));
    assert.deepEqual([byJob.encuestas.ok, byJob.encuestas.processed], [1, 2]);
    assert.equal(byJob["resumen-diario"].ok, 1);
    assert.equal(byJob["sitio-publish"].ok, 0);
    assert.match(String(byJob["sitio-publish"].error), /502/);
    const detail = db.raw.prepare("SELECT detail FROM cron_runs WHERE job = 'sitio-publish'").get() as { detail: string };
    assert.deepEqual(JSON.parse(detail.detail), { status: 502 });
  });
});
