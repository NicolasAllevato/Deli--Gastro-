import { createAdminClient } from "@/utils/db/admin";
import { ordersWindowDays, selectRecipients, type CampaignOrder, type Recipient, type Segment } from "./segments.ts";

type Db = ReturnType<typeof createAdminClient>;

/** Tope por campaña y por día: protege la calidad del número y el gasto del dueño. */
export const MAX_RECIPIENTS = 200;
export const MAX_CAMPAIGNS_PER_DAY = 2;
const DAY_MS = 86_400_000;

/** Pedidos de la ventana que mira el segmento; los que no miran pedidos no los piden. */
function recentOrders(db: Db, segment: Segment, now: Date = new Date()) {
  const days = ordersWindowDays(segment);
  if (days === null) return Promise.resolve({ data: [] as CampaignOrder[], error: null as { message: string } | null });
  const since = new Date(now.getTime() - days * DAY_MS).toISOString();
  return db.from("orders").select("client_id, created_at, status").gte("created_at", since);
}

/** Destinatarios actuales de un segmento (clientes con teléfono que aceptaron promociones y no dieron de baja su cuenta). */
export async function resolveRecipients(db: Db, segment: Segment): Promise<Recipient[]> {
  const [{ data: clients, error: clientsError }, { data: orders, error: ordersError }, { data: conversations, error: conversationsError }] = await Promise.all([
    db.from("clients").select("id, name, tier, wa_marketing_opt_in, unsubscribed_at").eq("wa_marketing_opt_in", true),
    recentOrders(db, segment),
    db.from("wa_conversations").select("client_id, client_phone").not("client_id", "is", null),
  ]);
  // Falla cerrado: una lista armada con datos que no se pudieron leer (por ejemplo sin saber quién dio de baja la cuenta) no se usa.
  const failed = clientsError ?? ordersError ?? conversationsError;
  if (failed) throw new Error(`No se pudieron leer los destinatarios: ${failed.message}`);
  // El teléfono del perfil no está verificado: se escribe al número desde el que el cliente dio el alta.
  const verifiedPhone = new Map((conversations ?? []).map((c) => [c.client_id, c.client_phone]));
  return selectRecipients(
    (clients ?? []).map((c) => ({
      id: c.id, name: c.name, phone: verifiedPhone.get(c.id) ?? null, tier: c.tier, optedIn: c.wa_marketing_opt_in,
      unsubscribed: Boolean(c.unsubscribed_at),
    })),
    orders ?? [],
    segment,
  );
}

/** Cuántos aceptaron promociones (y no se dieron de baja) pero todavía no tienen una conversación de WhatsApp vinculada: las campañas no los alcanzan. */
export async function countOptedInWithoutWhatsapp(db: Db): Promise<number> {
  const [{ data: clients, error: clientsError }, { data: conversations, error: conversationsError }] = await Promise.all([
    db.from("clients").select("id, unsubscribed_at").eq("wa_marketing_opt_in", true),
    db.from("wa_conversations").select("client_id").not("client_id", "is", null),
  ]);
  const failed = clientsError ?? conversationsError;
  if (failed) throw new Error(`No se pudieron leer los clientes: ${failed.message}`);
  const linked = new Set((conversations ?? []).map((c) => c.client_id));
  return (clients ?? []).filter((c) => !c.unsubscribed_at && !linked.has(c.id)).length;
}

/** Campañas manuales creadas en las últimas 24 h (las fallidas y el envío automático «te extrañamos» no cuentan). */
export async function campaignsToday(db: Db, now: Date = new Date()): Promise<number> {
  const since = new Date(now.getTime() - DAY_MS).toISOString();
  const { data } = await db.from("wa_campaigns").select("id, status, segment").gte("created_at", since);
  return (data ?? []).filter((c) => c.status !== "failed" && (c.segment as { kind?: unknown } | null)?.kind !== "winback").length;
}
