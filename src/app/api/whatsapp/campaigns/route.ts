import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/utils/db/admin";
import { guardAdmin } from "@/lib/auth/adminGuard";
import {
  MAX_CAMPAIGNS_PER_DAY,
  MAX_RECIPIENTS,
  campaignsToday,
  resolveRecipients,
} from "@/lib/whatsapp/campaigns";
import { clientFor, loadWhatsAppSettings } from "@/lib/whatsapp/config";
import { segmentSchema } from "@/lib/whatsapp/segment-schema";
import { INVITE_TEMPLATE, createInviteCampaign, inviteResults } from "@/lib/whatsapp/invite-campaign";
import { createPromoCampaign, PROMO_TEMPLATE } from "@/lib/whatsapp/promo-campaign";
import { findCustomTemplate } from "@/lib/whatsapp/custom-templates-db";
import { META_ERROR_MESSAGE, metaFailure, resolvePromoTemplate } from "@/lib/whatsapp/custom-templates-flow";

const HISTORY_LIMIT = 20;

const createSchema = z
  .object({
    name: z.string().trim().min(1, "Poné un nombre a la campaña").max(80),
    message: z.string().trim().max(300).default(""),
    segment: segmentSchema,
    /** Plantilla propia (nombre en wa_templates). Sin ella se usa la promoción de texto libre. */
    template: z.string().trim().min(1).max(60).optional(),
  })
  .strict()
  .refine((v) => v.template !== undefined || v.message.length > 0, { message: "Escribí el mensaje de la promoción", path: ["message"] });

const inviteSchema = z.object({ kind: z.literal("invite") }).strict();

/** Historial de campañas, la más reciente primero. Las invitaciones y promociones traen además el resultado por destinatario. */
export async function GET(req: NextRequest) {
  const denied = await guardAdmin(req, 60);
  if (denied) return denied;

  const db = createAdminClient();
  const { data } = await db
    .from("wa_campaigns")
    .select("id, name, message, status, recipients, sent, failed, created_at, finished_at, kind, stopped_at, stop_reason, segment")
    .order("created_at", { ascending: false })
    .limit(HISTORY_LIMIT);
  const campaigns = data ?? [];
  const invites = campaigns.filter((c) => c.kind === "invite" || c.kind === "promo").map((c) => c.id);
  try {
    const results = await inviteResults(db, invites);
    return NextResponse.json(campaigns.map((c) => ({ ...c, result: results.get(c.id) ?? null })));
  } catch {
    return NextResponse.json({ error: "No se pudo leer el resultado de las invitaciones." }, { status: 500 });
  }
}

/**
 * Crea una campaña de promoción con la lista congelada. NO envía nada: la pantalla va pidiendo tandas a /api/whatsapp/campaigns/[id]/batch. Reglas: solo a quienes aceptaron promociones, con la
 * plantilla aprobada por Meta, hasta 200 destinatarios y 2 campañas por día.
 */
export async function POST(req: NextRequest) {
  const denied = await guardAdmin(req, 10);
  if (denied) return denied;

  const body: unknown = await req.json().catch(() => null);
  if (inviteSchema.safeParse(body).success) return launchInvite();

  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Body inválido." }, { status: 400 });
  }
  const { name, segment } = parsed.data;

  const db = createAdminClient();
  const wa = clientFor(await loadWhatsAppSettings(db));
  if (!wa) return NextResponse.json({ error: "Conectá WhatsApp primero." }, { status: 400 });

  let message = parsed.data.message;
  let templateName = PROMO_TEMPLATE;
  try {
    const metaStatus = async (name: string) => (await wa.listTemplates()).find((t) => t.name === name)?.status;
    if (parsed.data.template) {
      const resolved = await resolvePromoTemplate({ findCustom: (n) => findCustomTemplate(db, n), metaStatus }, parsed.data.template);
      if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: resolved.status });
      templateName = resolved.templateName;
      message = resolved.message;
    } else if ((await metaStatus(PROMO_TEMPLATE)) !== "APPROVED") {
      return NextResponse.json({ error: "La plantilla de promoción todavía no está aprobada por Meta." }, { status: 409 });
    }
  } catch (error: unknown) {
    metaFailure("campaña", error);
    return NextResponse.json({ error: META_ERROR_MESSAGE }, { status: 502 });
  }

  if ((await campaignsToday(db)) >= MAX_CAMPAIGNS_PER_DAY) {
    return NextResponse.json({ error: `Ya lanzaste ${MAX_CAMPAIGNS_PER_DAY} campañas hoy. Probá mañana.` }, { status: 429 });
  }

  const recipients = await resolveRecipients(db, segment);
  if (recipients.length === 0) {
    return NextResponse.json({ error: "Nadie cumple ese segmento (o nadie aceptó recibir promociones)." }, { status: 400 });
  }
  if (recipients.length > MAX_RECIPIENTS) {
    return NextResponse.json(
      { error: `Son ${recipients.length} destinatarios y el máximo por campaña es ${MAX_RECIPIENTS}. Afiná el segmento.` },
      { status: 400 },
    );
  }

  try {
    const created = await createPromoCampaign(db, { name, message, segment, recipients, ...(parsed.data.template ? { templateName } : {}) });
    if (!created) return NextResponse.json({ error: "Ninguno de los destinatarios tiene un teléfono válido." }, { status: 400 });
    return NextResponse.json({ id: created.id, recipients: created.recipients }, { status: 201 });
  } catch (error: unknown) {
    console.error("[campaña] no se creó", error instanceof Error ? error.message : "error");
    return NextResponse.json({ error: "No se pudo crear la campaña. No se envió nada." }, { status: 500 });
  }
}

/**
 * Crea la campaña «Invitar a crear su cuenta» con la lista congelada. NO envía nada: la pantalla va pidiendo tandas a
 * /api/whatsapp/campaigns/[id]/batch. Mismos topes que la promoción (plantilla aprobada, 200 por campaña, 2 por día).
 */
async function launchInvite(): Promise<NextResponse> {
  const db = createAdminClient();
  const wa = clientFor(await loadWhatsAppSettings(db));
  if (!wa) return NextResponse.json({ error: "Conectá WhatsApp primero." }, { status: 400 });

  try {
    const template = (await wa.listTemplates()).find((t) => t.name === INVITE_TEMPLATE);
    if (template?.status !== "APPROVED") {
      return NextResponse.json({ error: "La plantilla de invitación todavía no está aprobada por Meta. Mandala a revisión desde Plantillas." }, { status: 409 });
    }
  } catch (error: unknown) {
    metaFailure("campaña invitación", error);
    return NextResponse.json({ error: META_ERROR_MESSAGE }, { status: 502 });
  }

  if ((await campaignsToday(db)) >= MAX_CAMPAIGNS_PER_DAY) {
    return NextResponse.json({ error: `Ya lanzaste ${MAX_CAMPAIGNS_PER_DAY} campañas hoy. Probá mañana.` }, { status: 429 });
  }
  try {
    const created = await createInviteCampaign(db);
    if (!created) return NextResponse.json({ error: "Nadie cumple las condiciones para recibir la invitación." }, { status: 400 });
    return NextResponse.json({ id: created.id, recipients: created.recipients, eligible: created.eligible }, { status: 201 });
  } catch (error: unknown) {
    console.error("[campaña invitación] no se creó", error instanceof Error ? error.message : "error");
    return NextResponse.json({ error: "No se pudo crear la campaña. No se envió nada." }, { status: 500 });
  }
}
