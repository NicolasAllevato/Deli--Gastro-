/**
 * Purga diaria de tablas que crecen sin tope (D1 `deli-gastro`). Solo el binding D1.
 * Todo valor entra por bind(); los cortes salen de `now`, así que el resultado es testeable.
 *
 * Qué se borra (ver docs/MIGRACIONES_D1.md, sección «Purga automática»):
 *  - fudo_sync_runs: corridas ok > 14 días y cualquiera > 90 días (los errores se conservan más para diagnosticar).
 *  - site_publish_runs > 14 días, wa_turn_replies > 14 días.
 *  - bot_nonces vencidos (expires_at en segundos epoch).
 *  - live_versions de pedidos ('order:<id>') que ya no existen, o Finalizados/Cancelados sin cambios hace > 30 días.
 *  - cron_runs (corridas de los crons): ok > 30 días y cualquiera > 90 días.
 *  - sesiones de Better Auth vencidas (`session.expiresAt`, texto ISO UTC).
 */
import type { SqlDatabase } from "../../../src/lib/data/sql.ts";

export interface PurgeEnv {
  DB?: SqlDatabase;
}

export type PurgeCounts = Record<string, number>;

const DAY_MS = 86_400_000;

const iso = (now: Date, days: number): string => new Date(now.getTime() - days * DAY_MS).toISOString();

interface PurgeStep {
  name: string;
  sql: string;
  binds: (now: Date) => Array<string | number>;
}

const STEPS: readonly PurgeStep[] = [
  { name: "fudo_sync_runs_ok", sql: "DELETE FROM fudo_sync_runs WHERE ok = 1 AND ran_at < ?", binds: (n) => [iso(n, 14)] },
  { name: "fudo_sync_runs_viejas", sql: "DELETE FROM fudo_sync_runs WHERE ran_at < ?", binds: (n) => [iso(n, 90)] },
  { name: "site_publish_runs", sql: "DELETE FROM site_publish_runs WHERE started_at < ?", binds: (n) => [iso(n, 14)] },
  { name: "wa_turn_replies", sql: "DELETE FROM wa_turn_replies WHERE created_at < ?", binds: (n) => [iso(n, 14)] },
  { name: "bot_nonces", sql: "DELETE FROM bot_nonces WHERE expires_at < ?", binds: (n) => [Math.floor(n.getTime() / 1000)] },
  {
    name: "live_versions_huerfanas",
    sql: "DELETE FROM live_versions WHERE topic LIKE 'order:%' AND NOT EXISTS (SELECT 1 FROM orders o WHERE 'order:' || o.id = live_versions.topic)",
    binds: () => [],
  },
  {
    name: "live_versions_cerrados",
    sql: `DELETE FROM live_versions WHERE topic LIKE 'order:%' AND updated_at < ?
          AND EXISTS (SELECT 1 FROM orders o WHERE 'order:' || o.id = live_versions.topic AND o.status IN ('Finalizados', 'Cancelado'))`,
    binds: (n) => [iso(n, 30)],
  },
  { name: "cron_runs_ok", sql: "DELETE FROM cron_runs WHERE ok = 1 AND ran_at < ?", binds: (n) => [iso(n, 30)] },
  { name: "cron_runs_viejas", sql: "DELETE FROM cron_runs WHERE ran_at < ?", binds: (n) => [iso(n, 90)] },
  { name: "sesiones_vencidas", sql: 'DELETE FROM "session" WHERE expiresAt < ?', binds: (n) => [n.toISOString()] },
];

/** Corre todos los pasos. Un paso que falla no frena a los otros: su error queda en `errors`. */
export async function purgeOldData(env: PurgeEnv, now: Date = new Date()): Promise<{ counts: PurgeCounts; errors: string[] }> {
  const db = env.DB;
  if (!db) throw new Error("Falta el binding D1 `DB`.");
  const counts: PurgeCounts = {};
  const errors: string[] = [];
  for (const step of STEPS) {
    try {
      const r = await db.prepare(step.sql).bind(...step.binds(now)).run();
      counts[step.name] = r.meta.changes;
    } catch (error) {
      errors.push(`${step.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { counts, errors };
}
