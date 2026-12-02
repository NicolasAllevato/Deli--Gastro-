import { REPORT_JOB, syncDailyReport, type ReportEnv } from "./report.ts";
import { purgeOldData, type PurgeEnv } from "./purge.ts";
import { recordCronRun } from "../../../src/lib/data/cron-runs.ts";

export type Env = ReportEnv & PurgeEnv;

/** Cron diario de la purga (07:30 UTC = 04:30 en Buenos Aires). Tiene que coincidir con wrangler.toml. */
export const PURGE_CRON = "30 7 * * *";
const WORKER = "finanzas-sync";

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

async function runPurge(env: Env): Promise<void> {
  try {
    const { counts, errors } = await purgeOldData(env);
    const processed = Object.values(counts).reduce((a, b) => a + b, 0);
    console.log("[finanzas-sync] purga", JSON.stringify(counts));
    await recordCronRun(env.DB, { worker: WORKER, job: "purga", ok: errors.length === 0, processed, detail: counts, error: errors.join(" | ") || null });
    if (errors.length) throw new Error(`purga con errores: ${errors.join(" | ")}`);
  } catch (error) {
    if (!(error instanceof Error && error.message.startsWith("purga con errores"))) {
      await recordCronRun(env.DB, { worker: WORKER, job: "purga", ok: false, error: messageOf(error) });
    }
    throw error;
  }
}

async function runReport(env: Env): Promise<void> {
  try {
    const days = await syncDailyReport(env);
    await recordCronRun(env.DB, { worker: WORKER, job: REPORT_JOB, ok: true, processed: days });
  } catch (error) {
    await recordCronRun(env.DB, { worker: WORKER, job: REPORT_JOB, ok: false, error: messageOf(error) });
    throw error;
  }
}

/**
 * Worker cron: cada hora agrega ingresos desde `orders` a `reports_daily` (recalcula los días pendientes desde la
 * última corrida OK); una vez al día purga tablas de historial que crecen sin tope. Cada corrida queda en `cron_runs`.
 * Usa únicamente el binding D1 `DB`.
 */
export default {
  async scheduled(event: { cron: string }, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }): Promise<void> {
    const task = event.cron === PURGE_CRON ? runPurge(env) : runReport(env);
    ctx.waitUntil(
      task.catch((error: unknown) => {
        console.error("[finanzas-sync]", messageOf(error));
        throw error;
      }),
    );
  },
};
