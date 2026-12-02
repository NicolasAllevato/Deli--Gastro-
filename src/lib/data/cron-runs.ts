/**
 * Registro de corridas de los crons (tabla `cron_runs`, migración 0034). Lo usan los Workers
 * encuestas-cron y finanzas-sync y lo lee el panel (/admin/fudo). Solo el contrato SqlDatabase.
 *
 * Registrar es "mejor esfuerzo": si la tabla todavía no existe (Worker desplegado antes de la migración)
 * el error se loguea y el job sigue; nunca tumba la tarea que estaba midiendo.
 */
import type { SqlDatabase } from "./sql.ts";

export interface CronRunInput {
  worker: string;
  job: string;
  ok: boolean;
  processed?: number | null;
  detail?: unknown;
  error?: string | null;
}

export interface CronRun {
  id: string;
  worker: string;
  job: string;
  ranAt: string;
  ok: boolean;
  processed: number | null;
  detail: string | null;
  error: string | null;
}

const DETAIL_MAX = 1000;
const ERROR_MAX = 500;

function detailText(detail: unknown): string | null {
  if (detail === undefined || detail === null) return null;
  const text = typeof detail === "string" ? detail : JSON.stringify(detail);
  return text.slice(0, DETAIL_MAX);
}

/** Guarda una corrida. Devuelve false (sin lanzar) si no se pudo escribir. */
export async function recordCronRun(db: SqlDatabase | undefined, run: CronRunInput, now: Date = new Date()): Promise<boolean> {
  if (!db) return false;
  try {
    await db
      .prepare("INSERT INTO cron_runs (id, worker, job, ran_at, ok, processed, detail, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(crypto.randomUUID(), run.worker, run.job, now.toISOString(), run.ok ? 1 : 0, run.processed ?? null, detailText(run.detail), run.error ? run.error.slice(0, ERROR_MAX) : null)
      .run();
    return true;
  } catch (error) {
    console.error("[cron_runs] no se pudo registrar la corrida", error instanceof Error ? error.message : error);
    return false;
  }
}

/** Última corrida OK de un job (marca para recuperar lo pendiente), o null si no hay o la tabla no existe. */
export async function lastOkRunAt(db: SqlDatabase, job: string): Promise<string | null> {
  try {
    const r = await db.prepare("SELECT ran_at FROM cron_runs WHERE job = ? AND ok = 1 ORDER BY ran_at DESC LIMIT 1").bind(job).first<{ ran_at: string }>();
    return r?.ran_at ?? null;
  } catch {
    return null;
  }
}

interface Row {
  id: string; worker: string; job: string; ran_at: string; ok: number; processed: number | null; detail: string | null; error: string | null;
}

/** Última corrida de cada job (ok o con error) y la última con error de cada uno, para mostrar en el panel. */
export async function lastRunPerJob(db: SqlDatabase): Promise<{ last: CronRun[]; lastFailures: CronRun[] }> {
  const map = (r: Row): CronRun => ({ id: r.id, worker: r.worker, job: r.job, ranAt: r.ran_at, ok: r.ok === 1, processed: r.processed, detail: r.detail, error: r.error });
  const last = await db
    .prepare(
      `SELECT id, worker, job, ran_at, ok, processed, detail, error FROM cron_runs c
        WHERE ran_at = (SELECT max(ran_at) FROM cron_runs WHERE job = c.job) ORDER BY worker, job`,
    )
    .all<Row>();
  const fails = await db
    .prepare(
      `SELECT id, worker, job, ran_at, ok, processed, detail, error FROM cron_runs c
        WHERE ok = 0 AND ran_at = (SELECT max(ran_at) FROM cron_runs WHERE job = c.job AND ok = 0) ORDER BY worker, job`,
    )
    .all<Row>();
  return { last: last.results.map(map), lastFailures: fails.results.map(map) };
}

/** Desde la app: binding D1 único. */
export async function readCronStatus(): Promise<{ last: CronRun[]; lastFailures: CronRun[] }> {
  const { getDb } = await import("./db.ts");
  return lastRunPerJob(await getDb());
}
