import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/utils/db/admin";
import { guardAdmin } from "@/lib/auth/adminGuard";
import { setInviteStopped } from "@/lib/whatsapp/invite-campaign";

const idSchema = z.string().uuid();
const patchSchema = z.object({ action: z.enum(["stop", "resume"]) }).strict();

type Ctx = { params: Promise<{ id: string }> };

/** «Frenar» y «Continuar» de una invitación: fija o limpia `stopped_at`. El servidor lo respeta también entre un mensaje y el siguiente. */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  const denied = await guardAdmin(req, 30);
  if (denied) return denied;

  const id = idSchema.safeParse((await ctx.params).id);
  const body = patchSchema.safeParse(await req.json().catch(() => null));
  if (!id.success || !body.success) return NextResponse.json({ error: "Pedido inválido." }, { status: 400 });

  try {
    const changed = await setInviteStopped(createAdminClient(), id.data, body.data.action === "stop");
    if (!changed) return NextResponse.json({ error: "Esa campaña ya terminó o no existe." }, { status: 409 });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "No se pudo actualizar la campaña." }, { status: 500 });
  }
}
