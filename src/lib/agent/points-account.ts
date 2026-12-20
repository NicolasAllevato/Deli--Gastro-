import type { createAdminClient } from "@/utils/db/admin";
import type { Database } from "@/types/database";
import { arSenderTail } from "../clients/link-code.ts";
import { RELINK_AFTER_DAYS, hasContinuity } from "../clients/link-continuity.ts";
import { REWARDS } from "../rewards-catalog.ts";
import { pointsBalance } from "../orders-create.ts";
import { WHATSAPP_PROVIDER_KEY, parseWhatsAppProvider } from "../whatsapp/provider.ts";

type Db = ReturnType<typeof createAdminClient>;
type Conversation = Pick<Database["public"]["Tables"]["wa_conversations"]["Row"], "client_id" | "client_phone">;

export const ACCOUNT_REQUIRED_MESSAGE = "Para consultar o canjear puntos hace falta una cuenta con este WhatsApp vinculado.";
export const POINTS_UNAVAILABLE_MESSAGE = "El canje de puntos no está disponible en este canal.";

export const RELINK_REQUIRED_MESSAGE = "Pasaron más de 180 días sin movimientos en esta cuenta: hay que volver a vincular este WhatsApp para usar los puntos.";
export { RELINK_AFTER_DAYS };
const DAY_MS = 86_400_000;
/** Tope de fechas leídas por tabla; si se alcanza la lectura puede estar truncada y se falla cerrado. */
const MAX_MOVEMENTS = 2000;

/** Cuenta vencida: el handler la desvincula solo si `verifiedAt` sigue siendo el que se leyó. */
export interface RelinkTarget { clientId: string; verifiedAt: string }

export type PointsAccess =
  | { ok: true; clientId: string }
  | { ok: false; code: "account_required" | "points_unavailable"; error: string }
  | { ok: false; code: "relink_required"; error: string; relink: RelinkTarget };

export interface PointsAccessOptions { now?: () => Date }

/** Con OpenWA (QR, solo pruebas) Meta no verificó el número del remitente: la identidad no vale. Si la lectura falla, tampoco. */
async function providerIsMeta(db: Db): Promise<boolean> {
  const { data, error } = await db.from("global_config").select("value").eq("key", WHATSAPP_PROVIDER_KEY).maybeSingle();
  return !error && parseWhatsAppProvider(data?.value) === "meta";
}

/**
 * Ficha habilitada para puntos: con cuenta (`user_id`), teléfono verificado por la vinculación y el mismo número que la conversación.
 * Una ficha suelta de WhatsApp o un teléfono sin verificar no alcanzan: cualquiera podría escribir desde un número ajeno cargado en una ficha.
 */
export async function pointsAccount(db: Db, conversation: Conversation): Promise<string | null> {
  const access = await pointsAccess(db, conversation);
  return access.ok ? access.clientId : null;
}

/** Como `pointsAccount`, pero dice por qué no: canal sin verificación (`points_unavailable`) o sin cuenta vinculada (`account_required`). */
export async function pointsAccess(db: Db, conversation: Conversation, opts: PointsAccessOptions = {}): Promise<PointsAccess> {
  if (!(await providerIsMeta(db))) return { ok: false, code: "points_unavailable", error: POINTS_UNAVAILABLE_MESSAGE };
  const account = await linkedAccount(db, conversation);
  if (!account) return { ok: false, code: "account_required", error: ACCOUNT_REQUIRED_MESSAGE };
  const now = (opts.now ?? (() => new Date()))();
  const active = await hasRecentActivity(db, account, now);
  if (active === null) return { ok: false, code: "points_unavailable", error: POINTS_UNAVAILABLE_MESSAGE };
  if (!active) return { ok: false, code: "relink_required", error: RELINK_REQUIRED_MESSAGE, relink: { clientId: account.id, verifiedAt: account.verifiedAt } };
  return { ok: true, clientId: account.id };
}

/**
 * Continuidad: entre la vinculación, cada movimiento posterior (pedido no cancelado de la ficha o acreditación de puntos; las compras de Fudo
 * caen en otra ficha pero acreditan acá) y ahora no puede haber un hueco de más de 180 días. Un pedido nuevo no tapa un hueco anterior: un
 * número reasignado no hereda la cuenta. Solo se consulta si la vinculación ya es vieja; `null` si una lectura falla o viene truncada.
 */
async function hasRecentActivity(db: Db, account: { id: string; verifiedAt: string }, now: Date): Promise<boolean | null> {
  const maxGapMs = RELINK_AFTER_DAYS * DAY_MS;
  const verifiedMs = Date.parse(account.verifiedAt);
  if (!Number.isFinite(verifiedMs)) return null;
  if (now.getTime() - verifiedMs <= maxGapMs) return true;
  const [orders, ledger] = await Promise.all([
    db.from("orders").select("created_at").eq("client_id", account.id).neq("status", "Cancelado").gt("created_at", account.verifiedAt).order("created_at").limit(MAX_MOVEMENTS),
    db.from("points_ledger").select("created_at").eq("client_id", account.id).gt("delta", 0).gt("created_at", account.verifiedAt).order("created_at").limit(MAX_MOVEMENTS),
  ]);
  if (orders.error || ledger.error) return null;
  const orderRows = orders.data ?? [];
  const ledgerRows = ledger.data ?? [];
  if (orderRows.length >= MAX_MOVEMENTS || ledgerRows.length >= MAX_MOVEMENTS) return null;
  const moments = [...orderRows, ...ledgerRows].map((r) => Date.parse(r.created_at));
  if (moments.some((m) => !Number.isFinite(m))) return null;
  return hasContinuity(verifiedMs, moments, now.getTime(), RELINK_AFTER_DAYS);
}

async function linkedAccount(db: Db, conversation: Conversation): Promise<{ id: string; verifiedAt: string } | null> {
  if (!conversation.client_id) return null;
  const tail = arSenderTail(conversation.client_phone);
  if (!tail) return null;
  const { data } = await db
    .from("clients")
    .select("id, user_id, phone_verified_at, phone_digits")
    .eq("id", conversation.client_id)
    .maybeSingle();
  if (!data?.user_id || !data.phone_verified_at || data.phone_digits !== tail) return null;
  return { id: data.id, verifiedAt: data.phone_verified_at };
}

export interface PointsSummary {
  points: number;
  /** Puntos comprometidos en un pago de Mercado Pago pendiente: no se pueden gastar hasta que se acredite o venza. */
  reserved: number;
  tier: string;
  rewards: Array<{ id: string; name: string; description: string; points_cost: number; affordable: boolean }>;
}

/** Saldo disponible (sin lo reservado en pagos pendientes), nivel y recompensas de la cuenta. */
export async function pointsSummary(db: Db, access: Extract<PointsAccess, { ok: true }>): Promise<PointsSummary> {
  const [{ available: points, reserved }, { data: client }] = await Promise.all([pointsBalance(db, access.clientId), db.from("clients").select("tier").eq("id", access.clientId).maybeSingle()]);
  return {
    points,
    reserved,
    tier: client?.tier ?? "Bronce",
    rewards: REWARDS.map((r) => ({ id: r.id, name: r.nombre, description: r.descripcion, points_cost: r.puntosRequeridos, affordable: points >= r.puntosRequeridos })),
  };
}
