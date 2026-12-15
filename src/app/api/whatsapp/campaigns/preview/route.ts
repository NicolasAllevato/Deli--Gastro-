import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/utils/db/admin";
import { guardAdmin } from "@/lib/auth/adminGuard";
import { MAX_CAMPAIGNS_PER_DAY, MAX_RECIPIENTS, campaignsToday, countOptedInWithoutWhatsapp, resolveRecipients } from "@/lib/whatsapp/campaigns";
import { clientFor, loadWhatsAppSettings } from "@/lib/whatsapp/config";
import { customerFirstName } from "@/lib/customer-name";
import { loadInviteAudience } from "@/lib/whatsapp/invite-audience";
import { INVITE_TEMPLATE } from "@/lib/whatsapp/invite-campaign";
import { segmentSchema } from "@/lib/whatsapp/segment-schema";

const SAMPLE = 5;

const bodySchema = z.object({ segment: segmentSchema }).strict();
const inviteSchema = z.object({ kind: z.literal("invite") }).strict();

/** Cuántos clientes recibirían la campaña, antes de enviarla. */
export async function POST(req: NextRequest) {
  const denied = await guardAdmin(req, 60);
  if (denied) return denied;

  const body: unknown = await req.json().catch(() => null);
  if (inviteSchema.safeParse(body).success) return previewInvite();

  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Segmento inválido." }, { status: 400 });

  const db = createAdminClient();
  const [recipients, today] = await Promise.all([resolveRecipients(db, parsed.data.segment), campaignsToday(db)]);
  // Solo importa cuando el segmento queda vacío; si falla, la vista previa sigue sin ese dato.
  const optedInUnlinked = recipients.length === 0 ? await countOptedInWithoutWhatsapp(db).catch(() => 0) : 0;

  return NextResponse.json({
    count: recipients.length,
    sample: recipients.slice(0, SAMPLE).map((r) => r.name),
    names: recipients.slice(0, MAX_RECIPIENTS).map((r) => r.name),
    maxRecipients: MAX_RECIPIENTS,
    campaignsLeftToday: Math.max(0, MAX_CAMPAIGNS_PER_DAY - today),
    optedInUnlinked,
  });
}

/**
 * Vista previa de la invitación: cuántos la recibirían (con el permiso marcado en la ficha) y cuántos clientes sin cuenta quedan afuera
 * y por qué. Solo primeros nombres en la muestra. Si una lectura falla no hay lista: 500 y nada para enviar.
 */
async function previewInvite(): Promise<NextResponse> {
  const db = createAdminClient();
  try {
    const wa = clientFor(await loadWhatsAppSettings(db));
    const [audience, today, templateStatus] = await Promise.all([
      loadInviteAudience(db),
      campaignsToday(db),
      wa ? wa.listTemplates().then((list) => list.find((t) => t.name === INVITE_TEMPLATE)?.status ?? "NOT_CREATED").catch(() => null) : Promise.resolve(null),
    ]);
    return NextResponse.json({
      eligible: audience.recipients.length,
      count: Math.min(audience.recipients.length, MAX_RECIPIENTS),
      excluded: audience.excluded,
      sample: audience.recipients.slice(0, SAMPLE).map((r) => customerFirstName(audience.names.get(r.clientId)) || "cliente"),
      names: audience.recipients.slice(0, MAX_RECIPIENTS).map((r) => audience.names.get(r.clientId) || "Cliente sin nombre"),
      maxRecipients: MAX_RECIPIENTS,
      campaignsLeftToday: Math.max(0, MAX_CAMPAIGNS_PER_DAY - today),
      connected: wa !== null,
      templateStatus,
    });
  } catch {
    return NextResponse.json({ error: "No se pudo armar la lista. No se envió nada: probá de nuevo." }, { status: 500 });
  }
}
