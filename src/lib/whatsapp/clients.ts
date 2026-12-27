import { createAdminClient } from "@/utils/db/admin";
import type { Database } from "@/types/database";
import { phoneKey, samePhone } from "./phone.ts";
import { findVerifiedClientId } from "./inbound.ts";

type Db = ReturnType<typeof createAdminClient>;
type Conversation = Database["public"]["Tables"]["wa_conversations"]["Row"];

const GENERIC_NAME = "Cliente WhatsApp";

/**
 * Le pone nombre a una ficha de WhatsApp que quedó con el genérico. Nunca toca una cuenta (user_id), una ficha de Fudo ni un nombre ya cargado.
 * El UPDATE exige el nombre leído: si otro pedido la completó antes, no pisa nada.
 */
async function completeGenericName(db: Db, clientId: string, name: string): Promise<void> {
  const { data } = await db.from("clients").select("name, user_id, source, fudo_customer_id").eq("id", clientId).maybeSingle();
  if (!data || data.user_id !== null || data.source === "fudo" || data.fudo_customer_id !== null) return;
  const current = (data.name ?? "").trim();
  if (current !== "" && current !== GENERIC_NAME) return;
  const { error } = await db.from("clients").update({ name }).eq("id", clientId).eq("name", data.name ?? "").is("user_id", null);
  if (error) console.error("[clients] completar nombre", error.message);
}

/**
 * El cliente de una conversación; si todavía no existe, se registra con el teléfono y el
 * nombre del perfil de WhatsApp. Los clientes de WhatsApp no tienen cuenta web (`user_id` null).
 */
export async function ensureClientForConversation(db: Db, conversation: Conversation, customerName?: string): Promise<string> {
  if (conversation.client_id) {
    if (customerName) await completeGenericName(db, conversation.client_id, customerName);
    return conversation.client_id;
  }

  const verified = await findVerifiedClientId(db, conversation.client_phone);
  if (verified) {
    await db.from("wa_conversations").update({ client_id: verified }).eq("id", conversation.id);
    return verified;
  }

  const { data, error } = await db
    .from("clients")
    .insert({ name: customerName ?? conversation.contact_name ?? GENERIC_NAME, phone: `+${conversation.client_phone}`, phone_digits: phoneKey(conversation.client_phone) })
    .select("id")
    .single();
  if (error) throw new Error("No se pudo registrar al cliente.");

  await db.from("wa_conversations").update({ client_id: data.id }).eq("id", conversation.id);
  return data.id;
}

const MAX_CLIENTS_SCANNED = 2000;

/** Todos los clientes cargados con ese teléfono (web y WhatsApp pueden haber creado filas distintas). */
export async function clientIdsWithPhone(db: Db, phone: string): Promise<string[]> {
  const { data } = await db.from("clients").select("id, phone").not("phone", "is", null).limit(MAX_CLIENTS_SCANNED);
  return (data ?? []).filter((c) => c.phone && samePhone(c.phone, phone)).map((c) => c.id);
}
