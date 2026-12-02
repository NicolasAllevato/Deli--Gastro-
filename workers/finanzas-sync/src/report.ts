/**
 * Reporte diario: agrega los pedidos del día (UTC) en reports_daily.
 * Solo el binding D1 (montos en centavos).
 */
import type { SqlDatabase } from "../../../src/lib/data/sql.ts";
import { lastOkRunAt } from "../../../src/lib/data/cron-runs.ts";

export interface ReportEnv {
  DB?: SqlDatabase;
}

interface Totals {
  totalOrders: number;
  ordersCancelled: number;
  /** En centavos. */
  income: number;
}

const CANCELLED = "Cancelado";

function dayRange(date: Date): { day: string; start: string; end: string } {
  const day = date.toISOString().slice(0, 10);
  return { day, start: `${day}T00:00:00.000Z`, end: `${day}T23:59:59.999Z` };
}

function totals(rows: Array<{ status: string; amount: number | string | null }>): Totals {
  const live = rows.filter((r) => r.status !== CANCELLED);
  return {
    totalOrders: rows.length,
    ordersCancelled: rows.length - live.length,
    income: live.reduce((sum, r) => sum + Number(r.amount ?? 0), 0),
  };
}

async function syncDay(db: SqlDatabase, date: Date, now: Date): Promise<void> {
  const { day, start, end } = dayRange(date);
  const { results } = await db
    .prepare("SELECT status, total_cents AS amount FROM orders WHERE created_at >= ? AND created_at <= ?")
    .bind(start, end)
    .all<{ status: string; amount: number }>();
  const t = totals(results);
  await db
    .prepare(
      `INSERT INTO reports_daily (id, report_date, total_income_cents, total_orders, orders_cancelled, generated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (report_date) DO UPDATE SET total_income_cents = excluded.total_income_cents,
         total_orders = excluded.total_orders, orders_cancelled = excluded.orders_cancelled, generated_at = excluded.generated_at`,
    )
    .bind(crypto.randomUUID(), day, Math.round(t.income), t.totalOrders, t.ordersCancelled, now.toISOString())
    .run();
}

export const REPORT_JOB = "reporte-diario";
/** Tope de días hacia atrás que se recalculan tras una caída larga. */
const MAX_CATCHUP_DAYS = 31;
const DAY_MS = 86_400_000;

/**
 * Días UTC a recalcular: desde el día de la última corrida OK (o ayer, si no hay marca) hasta hoy. Siempre incluye ayer
 * porque los pedidos de anoche se siguen cerrando o cancelando después de medianoche. Si el cron estuvo caído varios
 * días, la próxima corrida recupera todos los días pendientes (hasta 31); es idempotente (upsert por fecha).
 */
export function daysToSync(now: Date, lastOkIso: string | null): Date[] {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const yesterday = today - DAY_MS;
  const lastOk = lastOkIso ? new Date(lastOkIso) : null;
  const lastDay = lastOk && !Number.isNaN(lastOk.getTime()) ? Date.UTC(lastOk.getUTCFullYear(), lastOk.getUTCMonth(), lastOk.getUTCDate()) : yesterday;
  const from = Math.max(Math.min(lastDay, yesterday), today - MAX_CATCHUP_DAYS * DAY_MS);
  const days: Date[] = [];
  for (let t = from; t <= today; t += DAY_MS) days.push(new Date(t));
  return days;
}

/** Recalcula los días pendientes. Devuelve cuántos días (filas de reports_daily) escribió. */
export async function syncDailyReport(env: ReportEnv, now: Date = new Date()): Promise<number> {
  if (!env.DB) throw new Error("Falta el binding D1 DB");
  const days = daysToSync(now, await lastOkRunAt(env.DB, REPORT_JOB));
  for (const day of days) await syncDay(env.DB, day, now);
  return days.length;
}
