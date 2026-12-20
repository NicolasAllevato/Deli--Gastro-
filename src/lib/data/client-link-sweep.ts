/**
 * Barrido de vinculaciones vencidas: suelta la conversación de las cuentas cuyo WhatsApp lleva más de 187 días sin continuidad de movimientos
 * (el número pudo pasar a otra persona). Sin esto, el saldo a favor, la dirección guardada y el estado de los pedidos del titular anterior
 * seguirían llegando a quien escribe desde ese número. Los puntos y el saldo quedan en la cuenta.
 */
import { SWEEP_AFTER_DAYS, hasContinuity } from "../clients/link-continuity.ts";
import { expireStaleLink } from "./client-link.ts";
import type { SqlDatabase } from "./sql.ts";

/** Cuentas por corrida; las más viejas primero, así las sanas no tapan a las vencidas. */
export const SWEEP_LIMIT = 50;
const MAX_MOVEMENTS = 2000;

/** Prefijo del reclamo diario del barrido (`global_config`), distinto del de «te extrañamos». */
export const SWEEP_DAY_KEY_PREFIX = "vinculos_dia:";

/** Si quedó una cuenta sin revisar por una lectura o escritura fallida, el día se libera para reintentar en el próximo tick. */
export const sweepIncomplete = (r: SweepResult): boolean => r.failed > 0;

export interface SweepResult {
  candidates: number;
  expired: number;
  /** Cuentas que no se tocaron por una lectura o escritura fallida (se reintentan en la próxima corrida). */
  failed: number;
}

// Candidatas: vinculación con más de N días y algún hueco mayor a N días entre vinculación, movimientos y ahora. Es un prefiltro barato: la
// decisión final la toma `hasContinuity` con las fechas reales de cada cuenta.
const CANDIDATES_SQL = `
WITH m AS (
  SELECT client_id AS cid, created_at AS t FROM orders WHERE client_id IS NOT NULL AND status <> 'Cancelado'
  UNION ALL
  SELECT client_id, created_at FROM points_ledger WHERE delta > 0
)
SELECT c.id AS id, c.phone_verified_at AS verified
FROM clients c
WHERE c.phone_verified_at IS NOT NULL
  AND julianday(c.phone_verified_at) + ? < julianday(?)
  AND (
    NOT EXISTS (SELECT 1 FROM m WHERE m.cid = c.id AND julianday(m.t) > julianday(c.phone_verified_at) AND julianday(m.t) <= julianday(c.phone_verified_at) + ?)
    OR EXISTS (
      SELECT 1 FROM m p
      WHERE p.cid = c.id AND julianday(p.t) > julianday(c.phone_verified_at) AND julianday(p.t) + ? < julianday(?)
        AND NOT EXISTS (SELECT 1 FROM m q WHERE q.cid = c.id AND julianday(q.t) > julianday(p.t) AND julianday(q.t) <= julianday(p.t) + ?)
    )
  )
ORDER BY c.phone_verified_at
LIMIT ?`;

async function movementsOf(db: SqlDatabase, clientId: string, verifiedAt: string): Promise<number[] | null> {
  const [orders, ledger] = await Promise.all([
    db.prepare("SELECT created_at AS t FROM orders WHERE client_id = ? AND status <> 'Cancelado' AND created_at > ? LIMIT ?").bind(clientId, verifiedAt, MAX_MOVEMENTS).all<{ t: string }>(),
    db.prepare("SELECT created_at AS t FROM points_ledger WHERE client_id = ? AND delta > 0 AND created_at > ? LIMIT ?").bind(clientId, verifiedAt, MAX_MOVEMENTS).all<{ t: string }>(),
  ]);
  if (orders.results.length >= MAX_MOVEMENTS || ledger.results.length >= MAX_MOVEMENTS) return null;
  return [...orders.results, ...ledger.results].map((r) => Date.parse(r.t));
}

/** Idempotente y barato si no hay nada: una cuenta ya desvinculada deja de ser candidata. Una lectura fallida nunca desvincula. */
export async function expireStaleLinks(db: SqlDatabase, now: Date = new Date(), limit: number = SWEEP_LIMIT): Promise<SweepResult> {
  const days = SWEEP_AFTER_DAYS;
  const { results } = await db.prepare(CANDIDATES_SQL).bind(days, now.toISOString(), days, days, now.toISOString(), days, limit).all<{ id: string; verified: string }>();
  const out: SweepResult = { candidates: results.length, expired: 0, failed: 0 };
  for (const account of results) {
    try {
      const moments = await movementsOf(db, account.id, account.verified);
      if (!moments) { out.failed += 1; continue; }
      if (hasContinuity(Date.parse(account.verified), moments, now.getTime(), days)) continue;
      const released = await expireStaleLink(db, account.id, account.verified, { now: () => now });
      if (released.ok) out.expired += 1;
      else out.failed += 1;
    } catch (error: unknown) {
      out.failed += 1;
      console.error("[vinculos] no se pudo vencer una vinculación", error instanceof Error ? error.name : "error");
    }
  }
  return out;
}
