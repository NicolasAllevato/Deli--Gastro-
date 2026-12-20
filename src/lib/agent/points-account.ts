import type { createAdminClient } from "@/utils/db/admin";
import type { Database } from "@/types/database";
import { arSenderTail } from "../clients/link-code.ts";
import { REWARDS } from "../rewards-catalog.ts";
import { pointsBalance } from "../orders-create.ts";
import { WHATSAPP_PROVIDER_KEY, parseWhatsAppProvider } from "../whatsapp/provider.ts";

type Db = ReturnType<typeof createAdminClient>;
type Conversation = Pick<Database["public"]["Tables"]["wa_conversations"]["Row"], "client_id" | "client_phone">;

export const ACCOUNT_REQUIRED_MESSAGE = "Para consultar o canjear puntos hace falta una cuenta con este WhatsApp vinculado.";
export const POINTS_UNAVAILABLE_MESSAGE = "El canje de puntos no está disponible en este canal.";

export type PointsAccess = { ok: true; clientId: string } | { ok: false; code: "account_required" | "points_unavailable"; error: string };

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
export async function pointsAccess(db: Db, conversation: Conversation): Promise<PointsAccess> {
  if (!(await providerIsMeta(db))) return { ok: false, code: "points_unavailable", error: POINTS_UNAVAILABLE_MESSAGE };
  const clientId = await linkedAccount(db, conversation);
  return clientId ? { ok: true, clientId } : { ok: false, code: "account_required", error: ACCOUNT_REQUIRED_MESSAGE };
}

async function linkedAccount(db: Db, conversation: Conversation): Promise<string | null> {
  if (!conversation.client_id) return null;
  const tail = arSenderTail(conversation.client_phone);
  if (!tail) return null;
  const { data } = await db
    .from("clients")
    .select("id, user_id, phone_verified_at, phone_digits")
    .eq("id", conversation.client_id)
    .maybeSingle();
  if (!data?.user_id || !data.phone_verified_at || data.phone_digits !== tail) return null;
  return data.id;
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
