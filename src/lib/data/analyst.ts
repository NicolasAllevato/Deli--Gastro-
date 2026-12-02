/**
 * Lecturas AGREGADAS para el analista de informes (solo staff/sistema). Todo son conteos y promedios:
 * ninguna función devuelve nombres, teléfonos, direcciones ni textos de clientes.
 * Todo valor entra por bind(); el modelo nunca escribe SQL: pide cifras con herramientas de parámetros acotados.
 */
import { requireStaff, type Actor } from "./actor.ts";
import { fromCents } from "./money.ts";
import type { SqlDatabase } from "./sql.ts";
import { isMissingScheduledColumn, scheduleSettingsFrom } from "../scheduling.ts";

export interface Window {
  /** ISO UTC, inclusive. */
  from: string;
  /** ISO UTC, exclusivo. */
  to: string;
}

/** Categoría normalizada de un error: al modelo nunca le llega el texto libre (puede traer datos de clientes). */
export type ErrorCategory = "timeout" | "autenticacion" | "limite_de_uso" | "limite_in_d1" | "conexion" | "conexion_sitio" | "error_remoto" | "sin_detalle" | "otro";

export function classifyError(raw: string | null | undefined, connection: "conexion" | "conexion_sitio" = "conexion"): ErrorCategory {
  const t = (raw ?? "").toLowerCase();
  if (!t.trim()) return "sin_detalle";
  if (/too many sql variables|too many (parameters|bound)|limite_in|in \(/.test(t)) return "limite_in_d1";
  if (/timeout|timed out|abort|tiempo/.test(t)) return "timeout";
  if (/(401|403)|unauthor|forbidden|token|credenc|permiso|api key/.test(t)) return "autenticacion";
  if (/429|rate limit|too many requests|cuota|quota/.test(t)) return "limite_de_uso";
  if (/econn|enotfound|fetch failed|network|dns|socket|conexi|connection/.test(t)) return connection;
  if (/5\d\d|server error|bad gateway|unavailable/.test(t)) return "error_remoto";
  return "otro";
}

const HOUR_MS = 3_600_000;
const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
const round1 = (n: number): number => Math.round(n * 10) / 10;
const countMap = (rows: Array<{ k: string | null; n: number }>): Record<string, number> =>
  Object.fromEntries(rows.map((r) => [r.k ?? "sin_dato", num(r.n)]));

export interface ReclamosStats {
  total: number;
  porCategoria: Record<string, number>;
  porEstado: Record<string, number>;
  /** Minutos medios hasta resolver (solo los resueltos del período); null si ninguno. */
  minutosHastaResolver: number | null;
  conCompensacion: number;
  abiertosAhora: number;
}

export async function reclamosStats(db: SqlDatabase, actor: Actor, w: Window): Promise<ReclamosStats> {
  requireStaff(actor);
  const where = "created_at >= ? AND created_at < ?";
  const [cat, est, res, comp, open] = await Promise.all([
    db.prepare(`SELECT categoria AS k, count(*) AS n FROM reclamos WHERE ${where} GROUP BY categoria`).bind(w.from, w.to).all<{ k: string; n: number }>(),
    db.prepare(`SELECT estado AS k, count(*) AS n FROM reclamos WHERE ${where} GROUP BY estado`).bind(w.from, w.to).all<{ k: string; n: number }>(),
    db
      .prepare(`SELECT avg((julianday(resolved_at) - julianday(created_at)) * 1440) AS m FROM reclamos WHERE resolved_at IS NOT NULL AND ${where}`)
      .bind(w.from, w.to)
      .first<{ m: number | null }>(),
    db.prepare(`SELECT count(*) AS n FROM reclamos WHERE compensacion_tipo IS NOT NULL AND ${where}`).bind(w.from, w.to).first<{ n: number }>(),
    db.prepare("SELECT count(*) AS n FROM reclamos WHERE estado <> 'resuelto'").first<{ n: number }>(),
  ]);
  const porCategoria = countMap(cat.results);
  return {
    total: Object.values(porCategoria).reduce((a, b) => a + b, 0),
    porCategoria,
    porEstado: countMap(est.results),
    minutosHastaResolver: res?.m === null || res?.m === undefined ? null : round1(num(res.m)),
    conCompensacion: num(comp?.n),
    abiertosAhora: num(open?.n),
  };
}

export interface SyncKindStats {
  kind: string;
  runs: number;
  failed: number;
  lastRunAt: string | null;
  lastOkAt: string | null;
}
export interface FudoSyncStats {
  kinds: SyncKindStats[];
  /** Últimos errores (texto del sistema, sin datos de clientes), recortados. */
  recentErrors: Array<{ kind: string; at: string; categoria: ErrorCategory }>;
}

export async function fudoSyncStats(db: SqlDatabase, actor: Actor, w: Window): Promise<FudoSyncStats> {
  requireStaff(actor);
  // Acota el escaneo: la ventana pedida o, si es más corta, los 7 días previos a su fin (para saber la última corrida OK).
  const lookback = new Date(Math.min(Date.parse(w.from), Date.parse(w.to) - 7 * 24 * HOUR_MS)).toISOString();
  const [byKind, errors] = await Promise.all([
    db
      .prepare(
        `SELECT kind, sum(ran_at >= ? AND ran_at < ?) AS runs, sum(ok = 0 AND ran_at >= ? AND ran_at < ?) AS failed,
                max(ran_at) AS last_run, max(CASE WHEN ok = 1 THEN ran_at END) AS last_ok
         FROM fudo_sync_runs WHERE ran_at >= ? GROUP BY kind`,
      )
      .bind(w.from, w.to, w.from, w.to, lookback)
      .all<{ kind: string; runs: number; failed: number; last_run: string | null; last_ok: string | null }>(),
    db
      .prepare("SELECT kind, ran_at, error FROM fudo_sync_runs WHERE ok = 0 AND ran_at >= ? AND ran_at < ? ORDER BY ran_at DESC LIMIT 5")
      .bind(w.from, w.to)
      .all<{ kind: string; ran_at: string; error: string | null }>(),
  ]);
  return {
    kinds: byKind.results.map((r) => ({ kind: r.kind, runs: num(r.runs), failed: num(r.failed), lastRunAt: r.last_run, lastOkAt: r.last_ok })),
    recentErrors: errors.results.map((r) => ({ kind: r.kind, at: r.ran_at, categoria: classifyError(r.error) })),
  };
}

export interface SitePublishStats {
  runs: number;
  failed: number;
  porDisparador: Record<string, number>;
  lastRunAt: string | null;
  lastOkAt: string | null;
  recentErrors: Array<{ at: string; categoria: ErrorCategory }>;
}

export async function sitePublishStats(db: SqlDatabase, actor: Actor, w: Window): Promise<SitePublishStats> {
  requireStaff(actor);
  const where = "started_at >= ? AND started_at < ?";
  const [by, tot, errs] = await Promise.all([
    db.prepare(`SELECT trigger AS k, count(*) AS n FROM site_publish_runs WHERE ${where} GROUP BY trigger`).bind(w.from, w.to).all<{ k: string; n: number }>(),
    db
      .prepare(
        `SELECT count(*) AS runs, coalesce(sum(ok = 0), 0) AS failed, max(started_at) AS last_run,
                max(CASE WHEN ok = 1 THEN started_at END) AS last_ok
         FROM site_publish_runs WHERE ${where}`,
      )
      .bind(w.from, w.to)
      .first<{ runs: number; failed: number; last_run: string | null; last_ok: string | null }>(),
    db
      .prepare(`SELECT started_at, summary FROM site_publish_runs WHERE ok = 0 AND ${where} ORDER BY started_at DESC LIMIT 3`)
      .bind(w.from, w.to)
      .all<{ started_at: string; summary: string | null }>(),
  ]);
  return {
    runs: num(tot?.runs),
    failed: num(tot?.failed),
    porDisparador: countMap(by.results),
    lastRunAt: tot?.last_run ?? null,
    lastOkAt: tot?.last_ok ?? null,
    recentErrors: errs.results.map((r) => ({ at: r.started_at, categoria: classifyError(r.summary, "conexion_sitio") })),
  };
}

export interface OrderHealth {
  /** Estado del envío a Fudo de los pedidos del período (pending, sent, failed, skipped). */
  fudoSync: Record<string, number>;
  /** Pedidos abiertos hace más de `stuckHours` horas (sin cerrar ni cancelar). */
  stuckOpen: number;
  stuckHours: number;
  /** Pedidos de delivery de Fudo todavía sin ubicación en el mapa. */
  withoutLocation: number;
  /** Pedidos entregados hace más de un día cuya encuesta no salió. */
  surveyPending: number;
}

const STUCK_HOURS = 3;
const BASE_WHERE = "created_at >= ? AND created_at < ?";

/** Corre la consulta con el filtro de `scheduled_for`; si la columna todavía no existe, la repite sin él. */
async function withScheduleColumn<T>(run: (withColumn: boolean) => Promise<T>): Promise<T> {
  try {
    return await run(true);
  } catch (error: unknown) {
    if (!isMissingScheduledColumn(error)) throw error;
    return run(false);
  }
}

/** `programados_aviso_min` de `global_config` (JSON o número; 45 por defecto). */
async function prepLeadMinutes(db: SqlDatabase): Promise<number> {
  const row = await db.prepare("SELECT value FROM global_config WHERE key = 'programados_aviso_min'").first<{ value: unknown }>().catch(() => null);
  let raw: unknown = row?.value;
  if (typeof raw === "string") {
    try { raw = JSON.parse(raw); } catch { /* texto plano */ }
  }
  return scheduleSettingsFrom({ programados_aviso_min: raw }).prepLeadMin;
}

export async function orderHealth(db: SqlDatabase, actor: Actor, w: Window, now: Date): Promise<OrderHealth> {
  requireStaff(actor);
  const stuckBefore = new Date(now.getTime() - STUCK_HOURS * HOUR_MS).toISOString();
  const surveyBefore = new Date(now.getTime() - 24 * HOUR_MS).toISOString();
  const where = BASE_WHERE;
  // Un pedido programado que espera su hora no está trabado: ni «abierto hace mucho» ni «pendiente de Fudo» (el gateway lo manda
  // `programados_aviso_min` antes). Sin la migración 0036 (columna scheduled_for) se cuenta como antes.
  const waitingFrom = new Date(now.getTime() + (await prepLeadMinutes(db)) * 60_000).toISOString();
  const [sync, stuck, geo, survey] = await Promise.all([
    withScheduleColumn(
      (on) => {
        // Misma constante `where` de la capa (lista blanca del test de consultas parametrizadas), con el filtro si la columna existe.
        const where = on ? `${BASE_WHERE} AND (scheduled_for IS NULL OR fudo_sync_status <> 'pending' OR scheduled_for <= ?)` : BASE_WHERE;
        return db
          .prepare(`SELECT fudo_sync_status AS k, count(*) AS n FROM orders WHERE fudo_sync_status IS NOT NULL AND ${where} GROUP BY fudo_sync_status`)
          .bind(...(on ? [w.from, w.to, waitingFrom] : [w.from, w.to]))
          .all<{ k: string; n: number }>();
      },
    ),
    withScheduleColumn(
      (on) => {
        const where = on ? `${BASE_WHERE} AND (scheduled_for IS NULL OR scheduled_for <= ?)` : BASE_WHERE;
        return db
          .prepare(`SELECT count(*) AS n FROM orders WHERE status NOT IN ('Finalizados', 'Cancelado') AND ${where}`)
          .bind(...(on ? [w.from, stuckBefore, now.toISOString()] : [w.from, stuckBefore]))
          .first<{ n: number }>();
      },
    ),
    db
      .prepare(
        `SELECT count(*) AS n FROM orders WHERE delivery_lat IS NULL AND delivery_address IS NOT NULL AND channel = 'fudo'
         AND fudo_sale_type = 'DELIVERY' AND ${where}`,
      )
      .bind(w.from, w.to)
      .first<{ n: number }>(),
    db
      .prepare(`SELECT count(*) AS n FROM orders WHERE status = 'Finalizados' AND survey_sent_at IS NULL AND delivered_at < ? AND ${where}`)
      .bind(surveyBefore, w.from, w.to)
      .first<{ n: number }>(),
  ]);
  return {
    fudoSync: countMap(sync.results),
    stuckOpen: num(stuck?.n),
    stuckHours: STUCK_HOURS,
    withoutLocation: num(geo?.n),
    surveyPending: num(survey?.n),
  };
}

export interface BotStats {
  conversationsActive: number;
  conversationsNew: number;
  /** Conversaciones atendidas por una persona en este momento (derivadas). */
  handedToHuman: number;
  messagesIn: number;
  messagesOut: number;
  tokens: number;
}

export async function botStats(db: SqlDatabase, actor: Actor, w: Window): Promise<BotStats> {
  requireStaff(actor);
  const [act, nuevas, msgs] = await Promise.all([
    db
      .prepare("SELECT count(*) AS n, coalesce(sum(human_takeover), 0) AS h FROM wa_conversations WHERE last_inbound_at >= ? AND last_inbound_at < ?")
      .bind(w.from, w.to)
      .first<{ n: number; h: number }>(),
    db.prepare("SELECT count(*) AS n FROM wa_conversations WHERE created_at >= ? AND created_at < ?").bind(w.from, w.to).first<{ n: number }>(),
    db
      .prepare("SELECT direction AS k, count(*) AS n, coalesce(sum(tokens), 0) AS t FROM wa_messages WHERE created_at >= ? AND created_at < ? GROUP BY direction")
      .bind(w.from, w.to)
      .all<{ k: string; n: number; t: number }>(),
  ]);
  const by = (dir: string) => msgs.results.find((r) => r.k === dir);
  return {
    conversationsActive: num(act?.n),
    conversationsNew: num(nuevas?.n),
    handedToHuman: num(act?.h),
    messagesIn: num(by("in")?.n),
    messagesOut: num(by("out")?.n),
    tokens: msgs.results.reduce((s, r) => s + num(r.t), 0),
  };
}

export interface LoyaltyStats {
  clients: number;
  porNivel: Record<string, number>;
  pointsOutstanding: number;
  clientsWithCredit: number;
  creditOutstanding: number;
  pointsEarned: number;
  pointsRedeemed: number;
  /** Movimientos de saldo a favor del período por motivo: cantidad y monto neto en pesos. */
  creditMovements: Record<string, { count: number; net: number }>;
}

export async function loyaltyStats(db: SqlDatabase, actor: Actor, w: Window): Promise<LoyaltyStats> {
  requireStaff(actor);
  const [tiers, totals, points, credit] = await Promise.all([
    db.prepare("SELECT tier AS k, count(*) AS n FROM clients WHERE is_anonymous = 0 GROUP BY tier").all<{ k: string; n: number }>(),
    db
      .prepare(
        `SELECT count(*) AS clients, coalesce(sum(total_points), 0) AS pts, coalesce(sum(credit_cents > 0), 0) AS with_credit,
                coalesce(sum(credit_cents), 0) AS credit FROM clients WHERE is_anonymous = 0`,
      )
      .first<{ clients: number; pts: number; with_credit: number; credit: number }>(),
    db
      .prepare(
        `SELECT coalesce(sum(CASE WHEN delta > 0 THEN delta END), 0) AS earned, coalesce(-sum(CASE WHEN delta < 0 THEN delta END), 0) AS redeemed
         FROM points_ledger WHERE created_at >= ? AND created_at < ?`,
      )
      .bind(w.from, w.to)
      .first<{ earned: number; redeemed: number }>(),
    db
      .prepare("SELECT motivo AS k, count(*) AS n, coalesce(sum(delta_cents), 0) AS c FROM credit_ledger WHERE created_at >= ? AND created_at < ? GROUP BY motivo")
      .bind(w.from, w.to)
      .all<{ k: string; n: number; c: number }>(),
  ]);
  return {
    clients: num(totals?.clients),
    porNivel: countMap(tiers.results),
    pointsOutstanding: num(totals?.pts),
    clientsWithCredit: num(totals?.with_credit),
    creditOutstanding: fromCents(num(totals?.credit)),
    pointsEarned: num(points?.earned),
    pointsRedeemed: num(points?.redeemed),
    creditMovements: Object.fromEntries(credit.results.map((r) => [r.k, { count: num(r.n), net: fromCents(num(r.c)) }])),
  };
}

export interface CourierStats {
  activeCouriers: number;
  /** Habilitaciones diarias del período por estado. */
  shifts: Record<string, number>;
  /** Un renglón por repartidor, sin nombres: «R1», «R2»… ordenado por entregas. */
  workload: Array<{ id: string; deliveries: number; avgRouteMinutes: number | null }>;
}

export async function courierStats(db: SqlDatabase, actor: Actor, w: Window, days: { from: string; to: string }): Promise<CourierStats> {
  requireStaff(actor);
  const [active, shifts, load] = await Promise.all([
    db.prepare("SELECT count(*) AS n FROM couriers WHERE active = 1").first<{ n: number }>(),
    db
      .prepare("SELECT status AS k, count(*) AS n FROM courier_shifts WHERE shift_day >= ? AND shift_day < ? GROUP BY status")
      .bind(days.from, days.to)
      .all<{ k: string; n: number }>(),
    db
      .prepare(
        `SELECT count(*) AS n, avg((julianday(delivered_at) - julianday(picked_up_at)) * 1440) AS route
         FROM orders WHERE courier_user_id IS NOT NULL AND delivered_at >= ? AND delivered_at < ?
         GROUP BY courier_user_id ORDER BY n DESC LIMIT 20`,
      )
      .bind(w.from, w.to)
      .all<{ n: number; route: number | null }>(),
  ]);
  return {
    activeCouriers: num(active?.n),
    shifts: countMap(shifts.results),
    workload: load.results.map((r, i) => ({ id: `R${i + 1}`, deliveries: num(r.n), avgRouteMinutes: r.route === null ? null : round1(num(r.route)) })),
  };
}

export interface InactiveCustomers {
  withOrders: number;
  inactive30: number;
  inactive60: number;
  inactive90: number;
}

/** Clientes registrados (no anónimos) con pedidos, según hace cuánto pidieron por última vez. */
export async function inactiveCustomers(db: SqlDatabase, actor: Actor, now: Date): Promise<InactiveCustomers> {
  requireStaff(actor);
  const ago = (days: number) => new Date(now.getTime() - days * 24 * HOUR_MS).toISOString();
  const row = await db
    .prepare(
      `SELECT count(*) AS total, coalesce(sum(last < ?), 0) AS d30, coalesce(sum(last < ?), 0) AS d60, coalesce(sum(last < ?), 0) AS d90
       FROM (SELECT max(o.created_at) AS last FROM orders o JOIN clients c ON c.id = o.client_id
             WHERE c.is_anonymous = 0 AND o.status <> 'Cancelado' GROUP BY o.client_id)`,
    )
    .bind(ago(30), ago(60), ago(90))
    .first<{ total: number; d30: number; d60: number; d90: number }>();
  return { withOrders: num(row?.total), inactive30: num(row?.d30), inactive60: num(row?.d60), inactive90: num(row?.d90) };
}

async function appDb(): Promise<SqlDatabase> {
  const { getDb } = await import("./db.ts");
  return getDb();
}

export const analystApp = {
  reclamos: async (actor: Actor, w: Window) => reclamosStats(await appDb(), actor, w),
  fudoSync: async (actor: Actor, w: Window) => fudoSyncStats(await appDb(), actor, w),
  sitePublish: async (actor: Actor, w: Window) => sitePublishStats(await appDb(), actor, w),
  orderHealth: async (actor: Actor, w: Window, now: Date) => orderHealth(await appDb(), actor, w, now),
  bot: async (actor: Actor, w: Window) => botStats(await appDb(), actor, w),
  loyalty: async (actor: Actor, w: Window) => loyaltyStats(await appDb(), actor, w),
  couriers: async (actor: Actor, w: Window, days: { from: string; to: string }) => courierStats(await appDb(), actor, w, days),
  inactive: async (actor: Actor, now: Date) => inactiveCustomers(await appDb(), actor, now),
};
