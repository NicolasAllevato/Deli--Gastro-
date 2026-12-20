import type { createAdminClient } from "@/utils/db/admin";
import type { WhatsAppClient } from "./client.ts";
import { clientFor, loadWhatsAppSettings } from "./config.ts";
import { runInviteBatch } from "./invite-campaign.ts";
import { createPromoCampaign, PROMO_TEMPLATE } from "./promo-campaign.ts";
import { phoneKey } from "./phone.ts";
import type { Recipient } from "./segments.ts";
import { claimDay, dayClaimed, purgeOldClaims, releaseDay } from "../daily-claim.ts";
import { readWinbackEnabled } from "./winback-switch.ts";
import { WINBACK_DAYS, activeClientIds, chunksOf } from "./winback-activity.ts";

type Db = ReturnType<typeof createAdminClient>;
type Sender = Pick<WhatsAppClient, "sendTemplate" | "listTemplates">;

export { WINBACK_ENABLED_KEY, parseWinbackEnabled, readWinbackEnabled, saveWinbackEnabled } from "./winback-switch.ts";

export const WINBACK_MESSAGE = "Hace un tiempo que no te vemos por La Gambeta y te extrañamos: cuando quieras, te esperamos con algo rico.";
export const WINBACK_DAY_KEY_PREFIX = "winback_dia:";
/** Tope de mensajes por día: protege la calidad del número y el gasto. */
export const WINBACK_DAILY_CAP = 20;
export const WINBACK_FROM_HOUR = 11;
export const WINBACK_TO_HOUR = 20;
const BA_OFFSET_MS = 3 * 60 * 60 * 1000;
/** Frenos de Meta que se retoman al día siguiente; un freno manual o «sin confirmar» necesita a una persona. */
const RESUMABLE_STOPS = new Set(["limite", "cuenta", "plantilla"]);

const buenosAires = (now: Date) => new Date(now.getTime() - BA_OFFSET_MS);
/** Ventana de envío: de 11:00 a 19:59 de Buenos Aires. */
export const inSendWindow = (now: Date): boolean => {
  const h = buenosAires(now).getUTCHours();
  return h >= WINBACK_FROM_HOUR && h < WINBACK_TO_HOUR;
};

function must<T>(res: { data: T | null; error: { message: string } | null }, what: string): T {
  if (res.error || res.data === null) throw new Error(`No se pudo leer ${what}: ${res.error?.message ?? "sin datos"}`);
  return res.data;
}

const isWinback = (segment: unknown): boolean => typeof segment === "object" && segment !== null && (segment as { kind?: unknown }).kind === "winback";

/**
 * Quién recibe «te extrañamos»: aceptó promociones, no dio de baja, tiene WhatsApp vinculado, compró al menos una vez (pedido no cancelado)
 * y no tuvo actividad en 180 días. Quien nunca pidió no entra. No se repite: si ya recibió uno después de su último pedido, queda afuera.
 */
export async function loadWinbackAudience(db: Db, now: Date): Promise<Recipient[]> {
  const [clients, conversations] = await Promise.all([
    db.from("clients").select("id, name, unsubscribed_at").eq("wa_marketing_opt_in", true),
    db.from("wa_conversations").select("client_id, client_phone").not("client_id", "is", null),
  ]);
  const phones = new Map(must(conversations, "las conversaciones").map((c) => [c.client_id as string, c.client_phone]));
  const candidates = must(clients, "los clientes").filter((c) => !c.unsubscribed_at && phones.has(c.id));
  if (candidates.length === 0) return [];

  const active = await activeClientIds(db, candidates.map((c) => c.id), now);
  const quiet = candidates.filter((c) => !active.has(c.id));

  const lastOrder = new Map<string, number>();
  for (const part of chunksOf(quiet.map((c) => c.id))) {
    const orders = must(await db.from("orders").select("client_id, created_at").in("client_id", part).neq("status", "Cancelado"), "los pedidos");
    for (const o of orders) {
      const at = Date.parse(o.created_at);
      if (o.client_id && Number.isFinite(at)) lastOrder.set(o.client_id, Math.max(lastOrder.get(o.client_id) ?? 0, at));
    }
  }

  const alreadyAsked = await lastWinbackAt(db, quiet.map((c) => c.id));
  const byKey = new Map<string, Recipient>();
  for (const c of quiet) {
    const last = lastOrder.get(c.id);
    if (last === undefined) continue;
    if ((alreadyAsked.get(c.id) ?? 0) > last) continue;
    const phone = phones.get(c.id)!;
    const key = phoneKey(phone);
    if (key && key.length === 10 && !byKey.has(key)) byKey.set(key, { id: c.id, name: c.name, phone });
  }
  return [...byKey].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, r]) => r);
}

/** Cuándo se creó la última campaña «te extrañamos» que incluyó a cada cliente (en cualquier estado: un fallido tampoco se reintenta). */
async function lastWinbackAt(db: Db, clientIds: readonly string[]): Promise<Map<string, number>> {
  const campaigns = must(await db.from("wa_campaigns").select("id, created_at, segment").eq("kind", "promo"), "las campañas").filter((c) => isWinback(c.segment));
  const createdAt = new Map(campaigns.map((c) => [c.id, Date.parse(c.created_at)]));
  const out = new Map<string, number>();
  if (createdAt.size === 0) return out;
  const wanted = new Set(clientIds);
  for (const part of chunksOf([...createdAt.keys()])) {
    const rows = must(await db.from("wa_campaign_recipients").select("campaign_id, client_id").in("campaign_id", part), "los destinatarios");
    for (const r of rows) {
      if (!r.client_id || !wanted.has(r.client_id)) continue;
      out.set(r.client_id, Math.max(out.get(r.client_id) ?? 0, createdAt.get(r.campaign_id) ?? 0));
    }
  }
  return out;
}

/** Campaña «te extrañamos» a medio enviar que puede seguir hoy (cortada por un corte o por un freno de Meta que ya pasó). */
async function resumableCampaign(db: Db): Promise<string | null> {
  const rows = must(await db.from("wa_campaigns").select("id, segment, stopped_at, stop_reason").eq("kind", "promo").eq("status", "sending").order("created_at", { ascending: false }).limit(20), "las campañas");
  for (const c of rows) {
    if (!isWinback(c.segment)) continue;
    if (!c.stopped_at) return c.id;
    if (c.stop_reason && RESUMABLE_STOPS.has(c.stop_reason)) {
      const cleared = await db.from("wa_campaigns").update({ stopped_at: null, stop_reason: null }).eq("id", c.id).eq("stop_reason", c.stop_reason).select("id");
      if (cleared.error) throw new Error("No se pudo retomar la campaña.");
      return c.id;
    }
  }
  return null;
}

export type WinbackOutcome = { sent: number; reason?: string; campaignId?: string; recipients?: number };

export interface WinbackDeps {
  wa?: Sender | null;
}

/**
 * Lo llama el cron: una vez por día, entre las 11 y las 20 h de Buenos Aires, manda «te extrañamos» a hasta 20 clientes que no vuelven hace
 * más de 180 días. Con el interruptor apagado o ilegible no hace nada; sin la plantilla aprobada no crea ninguna campaña.
 */
export async function runWinbackIfDue(db: Db, now: Date = new Date(), deps: WinbackDeps = {}): Promise<WinbackOutcome> {
  let enabled: boolean;
  try {
    enabled = await readWinbackEnabled(db);
  } catch {
    return { sent: 0, reason: "interruptor_ilegible" };
  }
  if (!enabled) return { sent: 0, reason: "desactivado" };
  if (!inSendWindow(now)) return { sent: 0, reason: "fuera_de_horario" };

  if (await dayClaimed(db, WINBACK_DAY_KEY_PREFIX, now)) return { sent: 0, reason: "ya_corrio_hoy" };
  const wa = deps.wa === undefined ? clientFor(await loadWhatsAppSettings(db)) : deps.wa;
  if (!wa) return { sent: 0, reason: "sin_whatsapp" };
  try {
    const template = (await wa.listTemplates()).find((t) => t.name === PROMO_TEMPLATE);
    if (template?.status !== "APPROVED") return { sent: 0, reason: "plantilla_no_aprobada" };
  } catch {
    return { sent: 0, reason: "meta_no_responde" };
  }

  if (!(await claimDay(db, WINBACK_DAY_KEY_PREFIX, now))) return { sent: 0, reason: "ya_corrio_hoy" };
  await purgeOldClaims(db, WINBACK_DAY_KEY_PREFIX, now);

  let campaignId: string | null;
  let recipients: number | undefined;
  try {
    campaignId = await resumableCampaign(db);
    if (!campaignId) {
      const audience = (await loadWinbackAudience(db, now)).slice(0, WINBACK_DAILY_CAP);
      const day = new Intl.DateTimeFormat("es-AR", { day: "2-digit", month: "2-digit", timeZone: "America/Argentina/Buenos_Aires" }).format(now);
      const created = audience.length === 0
        ? null
        : await createPromoCampaign(db, { name: `Te extrañamos · ${day}`, message: WINBACK_MESSAGE, segment: { kind: "winback", days: WINBACK_DAYS }, recipients: audience });
      if (!created) return { sent: 0, reason: "sin_destinatarios" };
      campaignId = created.id;
      recipients = created.recipients;
    }
  } catch (error: unknown) {
    // Falló el armado antes de que exista la campaña: el día no se gasta y el próximo tick reintenta.
    await releaseDay(db, WINBACK_DAY_KEY_PREFIX, now);
    throw error;
  }

  const result = await runInviteBatch(db, campaignId, wa, WINBACK_DAILY_CAP);
  return { sent: result.counts.sent, campaignId, recipients, ...(result.stopReason ? { reason: `frenada_${result.stopReason}` } : {}) };
}
