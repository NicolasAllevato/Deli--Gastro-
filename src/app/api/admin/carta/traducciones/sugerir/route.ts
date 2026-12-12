import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/utils/db/admin";
import { createOpenAI, DEFAULT_MODEL } from "@/lib/agent/openai";
import { loadOpenAIKey } from "@/lib/agent/settings";
import { guardCarta } from "@/lib/carta/route-guard";
import { sugerirBodySchema, sugerirTraducciones, SUGERIR_MAX_TOKENS, SugerirError } from "@/lib/carta/sugerir";

/** Sugiere traducciones con IA. No guarda nada: el admin las revisa en pantalla y guarda a mano. */
export async function POST(req: NextRequest) {
  const { denied } = await guardCarta(req, 5);
  if (denied) return denied;
  const parsed = sugerirBodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Mandá entre 1 y 60 textos de hasta 200 caracteres." }, { status: 400 });
  }
  try {
    const apiKey = await loadOpenAIKey(createAdminClient());
    if (!apiKey) return NextResponse.json({ error: "Cargá la clave de OpenAI en Agente IA para completar con IA." }, { status: 400 });
    const llm = createOpenAI({ apiKey, model: DEFAULT_MODEL, maxReplyTokens: SUGERIR_MAX_TOKENS });
    const { sugerencias, tokens } = await sugerirTraducciones(llm, parsed.data.textos);
    return NextResponse.json({
      sugerencias: [...sugerencias].map(([texto, tr]) => ({ texto, en: tr.en, pt: tr.pt })),
      tokens,
    });
  } catch (err) {
    console.error("[admin/carta/traducciones] sugerir", err instanceof Error ? err.message : err);
    const mensaje = err instanceof SugerirError ? err.message : "No se pudo completar con IA. Revisá la clave de OpenAI e intentá de nuevo.";
    return NextResponse.json({ error: mensaje }, { status: 502 });
  }
}
