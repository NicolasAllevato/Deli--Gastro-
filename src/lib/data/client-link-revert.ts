/**
 * Deshacer una vinculación de WhatsApp desde el admin (por ejemplo hecha por engaño): devuelve puntos, saldo, pedidos, reseñas,
 * reclamos, pagos pendientes y conversaciones a las fichas de origen que registró la auditoría `cliente.vinculo_whatsapp`
 * (ver mergeIntoAccount en client-link.ts) y deja la cuenta sin teléfono verificado.
 *
 * Solo el admin. Todo en un solo db.batch con guardas. La reversa queda registrada con id fijo `vinculo-revertido:<id de la auditoría>`
 * (clave primaria): una segunda reversa falla en la base y no hace nada. Los datos de las fichas (nombre, teléfono, dirección,
 * fudo_customer_id) y los pedidos de Fudo no se tocan; solo vuelven los totales, los asientos y lo de WhatsApp.
 *
 * Si la cuenta ya gastó parte de lo unido, se devuelve lo que alcance (nunca queda en negativo). Para que el saldo siga coincidiendo con la
 * suma de los asientos, el faltante se asienta con una fila de ajuste en la ficha de origen (resta) y otra en la cuenta (suma), y se anota en
 * la auditoría.
 *
 * Las auditorías anteriores a esta función no dicen de qué ficha salió cada fila: si hubo UNA sola ficha de origen se devuelve todo a ella
 * (sin reclamos ni pagos, que no se registraban); con varias se niega (`no_detail`).
 */
import { randomUUID } from "node:crypto";
import { arSenderNumbers, arSenderTail } from "../clients/link-code.ts";
import { ForbiddenError, type Actor } from "./actor.ts";
import { GUARD, rejectPendingSignups, tierParams } from "./client-link.ts";
import type { SqlDatabase, SqlStatement } from "./sql.ts";

const LINK_ACTION = "cliente.vinculo_whatsapp";
const REVERT_ACTION = "cliente.vinculo_revertido";
export const revertAuditId = (auditId: string): string => `vinculo-revertido:${auditId}`;

type Kind = "puntos" | "saldo" | "pedidos" | "reclamos" | "pagos";
const KINDS: readonly Kind[] = ["puntos", "saldo", "pedidos", "reclamos", "pagos"];

interface Detail {
  destino: string;
  conversacion?: string;
  origenes?: Array<{ id: string; puntos: number; saldo_cents: number }>;
  asientos_puntos?: string[];
  asientos_saldo?: string[];
  pedidos?: string[];
  principal?: string | null;
  mapa?: Partial<Record<Kind, Record<string, string>>>;
  truncado?: boolean;
}

interface Origin {
  id: string; puntos: number; saldoCents: number; puntosBack: number; saldoBack: number; ids: Record<Kind, string[]>;
}

interface Plan {
  auditId: string; detail: Detail; destId: string; destPoints: number; destCredit: number; origins: Origin[];
  puntos: number; saldoCents: number; faltantePuntos: number; faltanteSaldoCents: number;
}

export type PlanFailure = { kind: "not_found" | "already_reverted" | "superseded" | "no_detail" };

const noIds = (): Record<Kind, string[]> => ({ puntos: [], saldo: [], pedidos: [], reclamos: [], pagos: [] });
const asNumber = (v: unknown): number => (Number.isFinite(Number(v)) ? Math.max(0, Math.trunc(Number(v))) : 0);

function parseDetail(raw: string | null): Detail | null {
  try {
    const d = JSON.parse(raw ?? "") as Detail;
    return d && typeof d.destino === "string" ? d : null;
  } catch {
    return null;
  }
}

/** Filas a devolver por ficha: del mapa de la auditoría o, en las viejas con un solo origen, todo lo listado. */
function idsByOrigin(d: Detail): Map<string, Record<Kind, string[]>> | null {
  const origins = d.origenes ?? [];
  const out = new Map(origins.map((o) => [o.id, noIds()]));
  if (d.mapa) {
    for (const kind of KINDS) {
      for (const [id, origin] of Object.entries(d.mapa[kind] ?? {})) {
        const slot = out.get(origin);
        if (!slot) return null;
        slot[kind].push(id);
      }
    }
    return out;
  }
  if (origins.length > 1) return null;
  const only = out.get(origins[0]?.id ?? "");
  if (only) {
    only.puntos = d.asientos_puntos ?? [];
    only.saldo = d.asientos_saldo ?? [];
    only.pedidos = d.pedidos ?? [];
  }
  return out;
}

async function buildPlan(db: SqlDatabase, auditId: string): Promise<Plan | PlanFailure> {
  const audit = await db
    .prepare("SELECT id, detail, created_at FROM audit_log WHERE id = ? AND action = ?")
    .bind(auditId, LINK_ACTION)
    .first<{ id: string; detail: string | null; created_at: string }>();
  if (!audit) return { kind: "not_found" };
  const detail = parseDetail(audit.detail);
  if (!detail) return { kind: "no_detail" };
  if (await db.prepare("SELECT 1 AS x FROM audit_log WHERE id = ?").bind(revertAuditId(auditId)).first()) return { kind: "already_reverted" };
  const newer = await db
    .prepare(
      `SELECT 1 AS x FROM audit_log a WHERE a.action = ? AND json_extract(a.detail, '$.destino') = ? AND a.created_at > ?
         AND NOT EXISTS (SELECT 1 FROM audit_log r WHERE r.id = 'vinculo-revertido:' || a.id) LIMIT 1`,
    )
    .bind(LINK_ACTION, detail.destino, audit.created_at)
    .first();
  if (newer) return { kind: "superseded" };
  if (detail.truncado) return { kind: "no_detail" };
  const grouped = idsByOrigin(detail);
  if (!grouped) return { kind: "no_detail" };
  const dest = await db.prepare("SELECT total_points, credit_cents FROM clients WHERE id = ?").bind(detail.destino).first<{ total_points: number; credit_cents: number }>();
  if (!dest) return { kind: "not_found" };

  let pointsLeft = Math.max(0, dest.total_points);
  let creditLeft = Math.max(0, dest.credit_cents);
  const origins: Origin[] = (detail.origenes ?? []).map((o) => {
    const puntos = asNumber(o.puntos);
    const saldoCents = asNumber(o.saldo_cents);
    const puntosBack = Math.min(puntos, pointsLeft);
    const saldoBack = Math.min(saldoCents, creditLeft);
    pointsLeft -= puntosBack;
    creditLeft -= saldoBack;
    return { id: o.id, puntos, saldoCents, puntosBack, saldoBack, ids: grouped.get(o.id) ?? noIds() };
  });
  const sum = (pick: (o: Origin) => number) => origins.reduce((n, o) => n + pick(o), 0);
  return {
    auditId, detail, destId: detail.destino, destPoints: dest.total_points, destCredit: dest.credit_cents, origins,
    puntos: sum((o) => o.puntosBack), saldoCents: sum((o) => o.saldoBack),
    faltantePuntos: sum((o) => o.puntos - o.puntosBack), faltanteSaldoCents: sum((o) => o.saldoCents - o.saldoBack),
  };
}

const isFailure = (p: Plan | PlanFailure): p is PlanFailure => !("origins" in p);

function requireAdmin(actor: Actor): asserts actor is Extract<Actor, { kind: "admin" }> {
  if (actor.kind !== "admin") throw new ForbiddenError();
}

export interface RevertPreview {
  auditId: string; puntos: number; saldoCents: number; pedidos: number; faltantePuntos: number; faltanteSaldoCents: number; origenes: number;
}
export type PreviewResult = ({ kind: "ready" } & RevertPreview) | { kind: "none" | PlanFailure["kind"] };

async function countOrders(db: SqlDatabase, plan: Plan): Promise<number> {
  const orderIds = plan.origins.flatMap((o) => o.ids.pedidos);
  if (orderIds.length === 0) return 0;
  const row = await db
    .prepare("SELECT count(*) AS n FROM orders WHERE client_id = ? AND id IN (SELECT value FROM json_each(?))")
    .bind(plan.destId, JSON.stringify(orderIds))
    .first<{ n: number }>();
  return Number(row?.n ?? 0);
}

/** Qué volvería si se deshace la última vinculación de la cuenta (para la confirmación del admin). No cambia nada. */
export async function previewRevert(db: SqlDatabase, actor: Actor, clientId: string): Promise<PreviewResult> {
  requireAdmin(actor);
  const audit = await db
    .prepare("SELECT id FROM audit_log WHERE action = ? AND json_extract(detail, '$.destino') = ? ORDER BY created_at DESC, id DESC LIMIT 1")
    .bind(LINK_ACTION, clientId)
    .first<{ id: string }>();
  if (!audit) return { kind: "none" };
  const plan = await buildPlan(db, audit.id);
  if (isFailure(plan)) return plan;
  return {
    kind: "ready", auditId: plan.auditId, puntos: plan.puntos, saldoCents: plan.saldoCents, pedidos: await countOrders(db, plan),
    faltantePuntos: plan.faltantePuntos, faltanteSaldoCents: plan.faltanteSaldoCents, origenes: plan.origins.length,
  };
}

export type RevertResult =
  | { kind: "reverted"; puntos: number; saldoCents: number; pedidos: number; faltantePuntos: number; faltanteSaldoCents: number }
  | { kind: PlanFailure["kind"] | "conflict" };

const jsonOf = (ids: string[]): string => JSON.stringify(ids);

function moveRows(db: SqlDatabase, plan: Plan, o: Origin): SqlStatement[] {
  const to = (table: string, ids: string[]) =>
    db.prepare(`UPDATE ${table} SET client_id = ? WHERE client_id = ? AND id IN (SELECT value FROM json_each(?))`).bind(o.id, plan.destId, jsonOf(ids));
  return [
    to("points_ledger", o.ids.puntos),
    to("credit_ledger", o.ids.saldo),
    to("orders", o.ids.pedidos),
    to("reclamos", o.ids.reclamos),
    db
      .prepare(`UPDATE reviews SET client_id = ? WHERE client_id = ? AND order_id IN (SELECT value FROM json_each(?))`)
      .bind(o.id, plan.destId, jsonOf(o.ids.pedidos)),
    db
      .prepare(
        `UPDATE payment_intents SET client_id = ?, snapshot = json_set(snapshot, '$.clientId', ?), version = version + 1
         WHERE client_id = ? AND id IN (SELECT value FROM json_each(?))`,
      )
      .bind(o.id, o.id, plan.destId, jsonOf(o.ids.pagos)),
  ];
}

/** Devuelve una fila de ajuste (la suma o resta que el trigger aplica al saldo de la ficha). */
function adjustmentRow(db: SqlDatabase, table: "points_ledger" | "credit_ledger", clientId: string, delta: number, key: string, text: string): SqlStatement {
  return table === "points_ledger"
    ? db.prepare("INSERT INTO points_ledger (id, client_id, delta, description, idempotency_key) VALUES (?, ?, ?, ?, ?)").bind(randomUUID(), clientId, delta, text, key)
    : db
        .prepare("INSERT INTO credit_ledger (id, client_id, delta_cents, motivo, description, idempotency_key) VALUES (?, ?, ?, 'ajuste', ?, ?)")
        .bind(randomUUID(), clientId, delta, text, key);
}

async function conversationNumbers(db: SqlDatabase, conversationId: string | undefined): Promise<[string, string]> {
  const conv = conversationId
    ? await db.prepare("SELECT client_phone FROM wa_conversations WHERE id = ?").bind(conversationId).first<{ client_phone: string }>()
    : null;
  const tail = conv ? arSenderTail(conv.client_phone) : null;
  return tail ? arSenderNumbers(tail) : ["", ""];
}

async function revertStatements(db: SqlDatabase, plan: Plan, actorId: string, tiers: Array<string | number>): Promise<SqlStatement[]> {
  const { destId, origins, detail } = plan;
  const originIds = jsonOf(origins.map((o) => o.id));
  const allIds = jsonOf([destId, ...origins.map((o) => o.id)]);
  const totalPuntos = origins.reduce((n, o) => n + o.puntos, 0);
  const totalSaldo = origins.reduce((n, o) => n + o.saldoCents, 0);
  const principal = origins.some((o) => o.id === detail.principal) ? detail.principal ?? null : origins[0]?.id ?? null;
  const [withNine, withoutNine] = await conversationNumbers(db, detail.conversacion);
  const tag = (kind: string, id: string) => `revert:${plan.auditId}:${kind}:${id}`;

  const statements: SqlStatement[] = [
    db.prepare(GUARD("NOT EXISTS (SELECT 1 FROM audit_log WHERE id = ?)")).bind(revertAuditId(plan.auditId)),
    db.prepare(GUARD("(SELECT total_points FROM clients WHERE id = ?) = ? AND (SELECT credit_cents FROM clients WHERE id = ?) = ?")).bind(destId, plan.destPoints, destId, plan.destCredit),
    db.prepare(GUARD("(SELECT count(*) FROM clients WHERE id IN (SELECT value FROM json_each(?))) = ?")).bind(originIds, origins.length),
  ];
  // La cuenta recibe primero lo que no se puede devolver, así el total no pasa por debajo de cero al restar lo que sale.
  if (plan.faltantePuntos > 0) statements.push(adjustmentRow(db, "points_ledger", destId, plan.faltantePuntos, tag("puntos", destId), "Ajuste: puntos ya usados antes de deshacer la vinculación de WhatsApp"));
  if (plan.faltanteSaldoCents > 0) statements.push(adjustmentRow(db, "credit_ledger", destId, plan.faltanteSaldoCents, tag("saldo", destId), "Ajuste: saldo ya usado antes de deshacer la vinculación de WhatsApp"));
  for (const o of origins) statements.push(...moveRows(db, plan, o));
  // Los triggers de saldo solo corren en INSERT: al mover filas por UPDATE los totales se trasladan a mano.
  statements.push(db.prepare("UPDATE clients SET total_points = total_points - ?, credit_cents = credit_cents - ?, phone_verified_at = NULL WHERE id = ?").bind(totalPuntos, totalSaldo, destId));
  for (const o of origins) {
    statements.push(db.prepare("UPDATE clients SET total_points = total_points + ?, credit_cents = credit_cents + ? WHERE id = ?").bind(o.puntos, o.saldoCents, o.id));
    if (o.puntos > o.puntosBack) statements.push(adjustmentRow(db, "points_ledger", o.id, -(o.puntos - o.puntosBack), tag("puntos", o.id), "Ajuste: puntos ya usados antes de deshacer la vinculación de WhatsApp"));
    if (o.saldoCents > o.saldoBack) statements.push(adjustmentRow(db, "credit_ledger", o.id, -(o.saldoCents - o.saldoBack), tag("saldo", o.id), "Ajuste: saldo ya usado antes de deshacer la vinculación de WhatsApp"));
  }
  statements.push(
    db
      .prepare(
        `UPDATE clients SET tier = CASE WHEN total_points >= ? THEN ? WHEN total_points >= ? THEN ? WHEN total_points >= ? THEN ? WHEN total_points >= ? THEN ? ELSE 'Bronce' END
         WHERE id IN (SELECT value FROM json_each(?))`,
      )
      .bind(...tiers, allIds),
    db
      .prepare("UPDATE wa_conversations SET client_id = ? WHERE client_id = ? AND (id = ? OR client_phone IN (?, ?))")
      .bind(principal, destId, detail.conversacion ?? "", withNine, withoutNine),
    rejectPendingSignups(db, withNine, withoutNine, new Date().toISOString(), null),
    db
      .prepare("INSERT INTO audit_log (id, actor_id, actor_email, action, detail) VALUES (?, ?, NULL, ?, ?)")
      .bind(
        revertAuditId(plan.auditId), actorId, REVERT_ACTION,
        JSON.stringify({
          auditoria: plan.auditId, destino: destId, conversacion: detail.conversacion, origenes: origins.map((o) => o.id),
          puntos: plan.puntos, saldo_cents: plan.saldoCents, pedidos: origins.reduce((n, o) => n + o.ids.pedidos.length, 0),
          faltante_puntos: plan.faltantePuntos, faltante_saldo_cents: plan.faltanteSaldoCents,
        }),
      ),
  );
  return statements;
}

/**
 * Deshace la vinculación registrada en la auditoría `auditId`. Solo admin. Idempotente: la segunda vez devuelve `already_reverted`.
 * Si la cuenta cambió de saldo mientras se armaba (otra compra), devuelve `conflict` sin tocar nada: se reintenta.
 */
export async function revertLink(db: SqlDatabase, actor: Actor, auditId: string): Promise<RevertResult> {
  requireAdmin(actor);
  const plan = await buildPlan(db, auditId);
  if (isFailure(plan)) return plan;
  const pedidos = await countOrders(db, plan);
  const tiers = await tierParams(db);
  const statements = await revertStatements(db, plan, actor.userId, tiers);
  try {
    await db.batch(statements);
  } catch (error: unknown) {
    if (await db.prepare("SELECT 1 AS x FROM audit_log WHERE id = ?").bind(revertAuditId(auditId)).first()) return { kind: "already_reverted" };
    const message = error instanceof Error ? error.message : String(error);
    if (/malformed JSON|CHECK constraint|UNIQUE/i.test(message)) return { kind: "conflict" };
    throw error;
  }
  return { kind: "reverted", puntos: plan.puntos, saldoCents: plan.saldoCents, pedidos, faltantePuntos: plan.faltantePuntos, faltanteSaldoCents: plan.faltanteSaldoCents };
}
