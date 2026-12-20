import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/utils/db/admin";
import { guardAdmin, guardAdminUser } from "@/lib/auth/adminGuard";
import { actorFromSession, dataFor, usesD1 } from "@/lib/data";
import { readWinbackEnabled, saveWinbackEnabled } from "@/lib/whatsapp/winback";

const patchSchema = z.object({ enabled: z.boolean() }).strict();

/** Deja constancia de quién cambió el interruptor. Mejor esfuerzo: un fallo se loguea y el cambio ya guardado sigue valiendo. */
async function recordSwitchChange(userId: string, email: string | null, enabled: boolean): Promise<void> {
  if (!usesD1()) return;
  try {
    await (await dataFor(actorFromSession({ userId, role: "admin" }))).audit.record({
      actorId: userId,
      actorEmail: email,
      action: "winback.interruptor",
      detail: { enabled },
    });
  } catch (e: unknown) {
    console.error("[winback] auditoría", e instanceof Error ? e.message : String(e));
  }
}

/** Estado del mensaje automático «Te extrañamos». */
export async function GET(req: NextRequest) {
  const denied = await guardAdmin(req, 60);
  if (denied) return denied;
  try {
    return NextResponse.json({ enabled: await readWinbackEnabled(createAdminClient()) });
  } catch {
    return NextResponse.json({ error: "No se pudo leer el interruptor." }, { status: 500 });
  }
}

/** Enciende o apaga el mensaje automático «Te extrañamos». */
export async function PATCH(req: NextRequest) {
  const guard = await guardAdminUser(req, 20);
  if ("error" in guard) return guard.error;
  const { user } = guard;
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Pedido inválido." }, { status: 400 });
  try {
    await saveWinbackEnabled(createAdminClient(), parsed.data.enabled);
    await recordSwitchChange(user.id, user.email ?? null, parsed.data.enabled);
    return NextResponse.json({ enabled: parsed.data.enabled });
  } catch {
    return NextResponse.json({ error: "No se pudo guardar el interruptor." }, { status: 500 });
  }
}
