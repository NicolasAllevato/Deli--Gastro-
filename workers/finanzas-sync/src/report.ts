/**
 * Reporte diario: agrega los pedidos del día (UTC) en reports_daily.
 * Solo el binding D1 (montos en centavos).
 */
import type { SqlDatabase } from "../../../src/lib/data/sql.ts";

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

function dayRange(now: Date): { day: string; start: string; end: string } {
  const day = now.toISOString().slice(0, 10);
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

async function syncD1(db: SqlDatabase, now: Date): Promise<void> {
  const { day, start, end } = dayRange(now);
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

export async function syncDailyReport(env: ReportEnv, now: Date = new Date()): Promise<void> {
  if (!env.DB) throw new Error("Falta el binding D1 DB");
  return syncD1(env.DB, now);
}
