import { templateFirstName } from "../customer-name.ts";
import type { createAdminClient } from "@/utils/db/admin";
import type { Json } from "@/types/database";
import type { WhatsAppClient } from "./client.ts";
import type { Prepared } from "./invite-campaign.ts";
import { normalizePhone, phoneKey } from "./phone.ts";
import { safeError } from "./privacy.ts";
import type { Recipient, Segment } from "./segments.ts";
import { paramCount, renderPreview, sanitizeParam, type TemplateDef } from "./templates.ts";
import { insertWithSender } from "./sender.ts";

type Db = ReturnType<typeof createAdminClient>;
type Sender = Pick<WhatsAppClient, "sendTemplate">;

export const PROMO_TEMPLATE = "promocion";

export interface CreatedPromo {
  id: string;
  recipients: number;
}

/**
 * Crea la campaña de promoción con la lista congelada (un renglón por teléfono, como la invitación) para enviarla en tandas.
 * Quien no tiene un teléfono de al menos 10 dígitos o repite el de otro destinatario queda afuera de la lista.
 */
export async function createPromoCampaign(
  db: Db,
  input: { name: string; message: string; segment: Segment; recipients: readonly Recipient[]; templateName?: string },
): Promise<CreatedPromo | null> {
  const byKey = new Map<string, string>();
  for (const r of input.recipients) {
    const key = phoneKey(r.phone);
    if (key && key.length === 10 && !byKey.has(key)) byKey.set(key, r.id);
  }
  if (byKey.size === 0) return null;

  const { data: campaign, error } = await db
    .from("wa_campaigns")
    .insert({ name: input.name, message: input.message, segment: input.segment as Json, recipients: byKey.size, kind: "promo", template_name: input.templateName ?? null })
    .select("id")
    .single();
  if (error || !campaign) throw new Error("No se pudo crear la campaña.");

  const { error: listError } = await db
    .from("wa_campaign_recipients")
    .insert([...byKey].map(([key, clientId]) => ({ campaign_id: campaign.id, client_id: clientId, phone_digits: key })));
  if (listError) {
    await db.from("wa_campaigns").update({ status: "failed", finished_at: new Date().toISOString() }).eq("id", campaign.id);
    throw new Error("No se pudo guardar la lista de la campaña.");
  }
  return { id: campaign.id, recipients: byKey.size };
}

/**
 * Justo antes de mandar la promoción: vuelve a mirar la ficha destinataria (baja y permiso) y el teléfono verificado de su conversación.
 * Solo cuenta la ficha de cada destinatario, nunca otra alcanzada por teléfono. Si la base falla se lanza: nunca se envía sin saberlo.
 */
export function preparePromo(db: Db, wa: Sender, template: TemplateDef, message: string) {
  return async (row: { client_id: string | null; phone_digits: string }): Promise<Prepared> => {
    if (!row.client_id) return { skip: "sin_ficha" };
    const client = await db.from("clients").select("id, name, wa_marketing_opt_in, unsubscribed_at").eq("id", row.client_id).maybeSingle();
    if (client.error) throw new Error("No se pudo releer la ficha.");
    if (!client.data) return { skip: "sin_ficha" };
    if (client.data.unsubscribed_at) return { skip: "baja" };
    if (client.data.wa_marketing_opt_in !== true) return { skip: "sin_permiso" };

    const conversations = await db.from("wa_conversations").select("id, client_phone").eq("client_id", row.client_id);
    if (conversations.error) throw new Error("No se pudo leer la conversación.");
    const conversation = (conversations.data ?? []).find((c) => phoneKey(c.client_phone) === row.phone_digits);
    if (!conversation) return { skip: "telefono" };

    const to = normalizePhone(conversation.client_phone);
    // Una plantilla propia solo lleva el nombre; la de promoción también el mensaje libre.
    const name = sanitizeParam(templateFirstName(client.data.name));
    const params = paramCount(template.body) === 1 ? [name] : [name, sanitizeParam(message)];
    return {
      reserve: false,
      send: async () => {
        const wamid = await wa.sendTemplate(to, template.name, template.language, params);
        // El mensaje ya salió: si no queda en el historial de la conversación, no se cuenta como falla.
        try {
          const logged = await insertWithSender("sistema", (extra) => db.from("wa_messages")
            .insert({ conversation_id: conversation.id, wamid, direction: "out", type: "template", body: renderPreview(template, params), ...extra }));
          if (logged.error) console.error("[campaña] no quedó en el historial", safeError(logged.error));
        } catch (error: unknown) {
          console.error("[campaña] no quedó en el historial", safeError(error));
        }
        return wamid;
      },
    };
  };
}
