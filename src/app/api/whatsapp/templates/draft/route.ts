import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/utils/db/admin";
import { guardAdminUser } from "@/lib/auth/adminGuard";
import { createOpenAI, DEFAULT_MODEL } from "@/lib/agent/openai";
import { loadOpenAIKey } from "@/lib/agent/settings";
import { rateLimit } from "@/utils/rate-limit";
import { MAX_TEXTO, MIN_TEXTO } from "@/lib/whatsapp/custom-templates";
import { TEMPLATE_AGENT_MAX_TOKENS, armarPlantilla, draftBodySchema } from "@/lib/whatsapp/template-agent";

/** Arma con el asistente el borrador de una plantilla propia desde texto libre. No guarda ni crea nada en Meta. */
export async function POST(req: NextRequest) {
  const guard = await guardAdminUser(req, 10);
  if ("error" in guard) return guard.error;
  // Cada borrador cuesta una llamada a OpenAI: además del tope por IP, un tope diario por usuario.
  if (!(await rateLimit(`tpl-draft:${guard.user.id}`, 30, 86_400_000))) {
    return NextResponse.json({ error: "Llegaste al máximo de borradores por hoy. Probá mañana." }, { status: 429 });
  }

  const parsed = draftBodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: `Contanos qué querés decir, entre ${MIN_TEXTO} y ${MAX_TEXTO} caracteres.` }, { status: 400 });
  }

  try {
    const apiKey = await loadOpenAIKey(createAdminClient());
    if (!apiKey) return NextResponse.json({ error: "Cargá la clave de OpenAI en Agente IA para usar el asistente." }, { status: 400 });
    const llm = createOpenAI({ apiKey, model: DEFAULT_MODEL, maxReplyTokens: TEMPLATE_AGENT_MAX_TOKENS, jsonMode: true });
    const result = await armarPlantilla(parsed.data.texto, llm, DEFAULT_MODEL);
    if (!result.ok) {
      return NextResponse.json({ error: "El asistente no logró armar una plantilla que Meta acepte. Probá contarlo con otras palabras.", details: result.errors }, { status: 422 });
    }
    return NextResponse.json({ draft: result.draft, tokens: result.tokens, costUsd: result.costUsd });
  } catch (error: unknown) {
    console.error("[plantillas] draft", error instanceof Error ? error.message : "error");
    return NextResponse.json({ error: "No se pudo armar la plantilla con el asistente. Revisá la clave de OpenAI e intentá de nuevo." }, { status: 502 });
  }
}
