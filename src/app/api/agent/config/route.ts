import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/utils/db/admin";
import { guardAdmin, guardAdminUser } from "@/lib/auth/adminGuard";
import { canManageUsers, staffAccessOf } from "@/lib/auth/permissions";
import { isDemoMode } from "@/lib/demo/mode";
import { loadAgentSettings, loadOpenAIKey, saveOpenAIKey } from "@/lib/agent/settings";
import { maskSecret } from "@/lib/whatsapp/mask";
import { readConfig } from "@/lib/orders-server";
import { fotosSettingsFrom } from "@/lib/agente-fotos/settings";
import { almacenUsoFotos } from "@/lib/agente-fotos/server";
import { checkDailyCap } from "@/lib/analyst/dailyCap";
import { readBotSettings } from "@/lib/agent/bot-config";
import { BOT_RESPUESTAS_KEY, botRespuestasSchema, respuestasFromConfig } from "@/lib/agent/bot-respuestas";
import { actorFromSession, dataFor, demoOrD1 } from "@/lib/data";
import { requireRole, isAuthorizationError } from "@/lib/auth/requireRole";
import type { Json } from "@/types/database";

const putSchema = z
  .object({
    openaiKey: z.string().trim().min(10, "La clave parece incompleta").max(300).optional(),
    botRespuestas: botRespuestasSchema.optional(),
  })
  .strict()
  .refine((body) => body.openaiKey !== undefined || body.botRespuestas !== undefined, "Body inválido.");

async function currentState() {
  const db = createAdminClient();
  const [settings, key, config] = await Promise.all([loadAgentSettings(db), loadOpenAIKey(db), readConfig(db)]);
  const fotos = fotosSettingsFrom(config);
  const { usedUsd } = await checkDailyCap(almacenUsoFotos(db), fotos.capUsd, new Date()).catch(() => ({ usedUsd: 0 }));
  return {
    settings,
    fotos: { active: fotos.active, capUsd: fotos.capUsd, usedUsd },
    keyHint: maskSecret(key),
    bot: readBotSettings(config),
    respuestas: respuestasFromConfig(config),
    // openai: responde con el modelo real; demo: modelo de juguete; none: no puede responder.
    mode: key ? "openai" : isDemoMode() ? "demo" : "none",
  } as const;
}

export async function GET(req: NextRequest) {
  const denied = await guardAdmin(req, 60);
  if (denied) return denied;
  return NextResponse.json(await currentState());
}

/** Guarda la clave de OpenAI (solo escritura: nunca se devuelve completa) y/o los textos de «Respuestas del bot». */
export async function PUT(req: NextRequest) {
  const guard = await guardAdminUser(req, 20);
  if ("error" in guard) return guard.error;

  const parsed = putSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Body inválido." }, { status: 400 });
  }

  const { openaiKey, botRespuestas } = parsed.data;
  // La clave de OpenAI es una credencial de la cuenta: la cambia solo el dueño, aunque otro pueda editar el Agente IA.
  if (openaiKey !== undefined && !canManageUsers(staffAccessOf(guard.user.app_metadata))) {
    return NextResponse.json({ error: "Solo el dueño puede cambiar la clave de OpenAI." }, { status: 403 });
  }
  if (openaiKey !== undefined) {
    try {
      await saveOpenAIKey(createAdminClient(), openaiKey);
    } catch {
      return NextResponse.json({ error: "No se pudo guardar la clave." }, { status: 500 });
    }
  }
  if (botRespuestas !== undefined) {
    const auth = await requireRole("admin", req);
    if (isAuthorizationError(auth)) return auth.error;
    const rows: Array<{ key: string; value: Json }> = [{ key: BOT_RESPUESTAS_KEY, value: botRespuestas }];
    try {
      await demoOrD1(
        async () => {
          const { error } = await createAdminClient().from("global_config").upsert(rows, { onConflict: "key" });
          if (error) throw new Error(error.message);
        },
        async () => (await dataFor(actorFromSession({ userId: auth.user.id, role: auth.role }))).catalog.setConfigMany(rows),
      );
    } catch (err) {
      console.error("[agent/config] respuestas", err instanceof Error ? err.message : err);
      return NextResponse.json({ error: "No se pudieron guardar las respuestas." }, { status: 500 });
    }
  }
  return NextResponse.json(await currentState());
}
