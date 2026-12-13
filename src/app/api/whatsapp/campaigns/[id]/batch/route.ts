import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/utils/db/admin";
import { guardAdmin } from "@/lib/auth/adminGuard";
import { clientFor, loadWhatsAppSettings } from "@/lib/whatsapp/config";
import { runInviteBatch } from "@/lib/whatsapp/invite-campaign";
import { safeError } from "@/lib/whatsapp/privacy";

const idSchema = z.string().uuid();

type Ctx = { params: Promise<{ id: string }> };

/**
 * Envía la próxima tanda (20) de una invitación y devuelve el avance. La pantalla lo llama en bucle con una pausa entre tandas;
 * cerrar la pestaña solo pausa. Idempotente: cada destinatario se reclama antes de enviar, así que repetir el pedido o abrirlo
 * en dos pestañas no manda dos veces.
 */
export async function POST(req: NextRequest, ctx: Ctx) {
  const denied = await guardAdmin(req, 40);
  if (denied) return denied;

  const id = idSchema.safeParse((await ctx.params).id);
  if (!id.success) return NextResponse.json({ error: "Campaña inválida." }, { status: 400 });

  const db = createAdminClient();
  const wa = clientFor(await loadWhatsAppSettings(db));
  if (!wa) return NextResponse.json({ error: "Conectá WhatsApp primero." }, { status: 400 });

  try {
    return NextResponse.json(await runInviteBatch(db, id.data, wa));
  } catch (error: unknown) {
    console.error("[campaña invitación] tanda", safeError(error));
    return NextResponse.json({ error: "No se pudo enviar la tanda. Lo ya enviado no se repite: probá continuar." }, { status: 500 });
  }
}
