import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { guardAdmin } from "@/lib/auth/adminGuard";
import { isDemoMode } from "@/lib/demo/mode";
import { askTestAgent, type TestAgentFailure } from "@/lib/chat/test-agent";
import { webAgentDepsFromEnv } from "@/lib/chat/web-agent";

const bodySchema = z.object({
  /** Conversación hasta ahora, terminando en el mensaje del cliente a responder. */
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().trim().min(1).max(2000) }))
    .min(1)
    .max(40),
});

const NO_BINDING = "El probador usa el agente de WhatsApp y solo funciona en la app publicada.";

const FAILURES: Record<TestAgentFailure, { status: number; error: string }> = {
  no_binding: { status: 503, error: NO_BINDING },
  no_secret: { status: 503, error: "El probador no está configurado: falta el secreto interno del bot en la app." },
  timeout: { status: 504, error: "El agente tardó demasiado en responder. Probá de nuevo." },
  failed: { status: 502, error: "El agente no pudo responder. Probá de nuevo en un momento." },
};

/** Respuesta de ejemplo del modo demo, donde no existe el agente real. */
const DEMO_RESULT = {
  replies: ["Esto es una respuesta de ejemplo del modo demo. El agente real de WhatsApp responde acá, con tu menú y tus zonas, solo en la app publicada."],
  outcome: "demo",
  handoff: null,
} as const;

/**
 * Prueba el agente de WhatsApp sin WhatsApp: el Worker del bot corre el mismo turno que un cliente real, leyendo el
 * menú, las zonas y el conocimiento reales, pero sin guardar nada, sin armar pedidos y sin mandar mensajes.
 */
export async function POST(req: NextRequest) {
  const denied = await guardAdmin(req, 20);
  if (denied) return denied;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success || parsed.data.history.at(-1)?.role !== "user") {
    return NextResponse.json({ error: "Escribí un mensaje para probar." }, { status: 400 });
  }

  // Antes de mirar el binding: `next dev` expone uno aunque el Worker del bot no esté corriendo.
  if (isDemoMode()) return NextResponse.json(DEMO_RESULT);

  const out = await askTestAgent(parsed.data.history, await webAgentDepsFromEnv());
  if (!out.ok) {
    const { status, error } = FAILURES[out.failure];
    return NextResponse.json({ error }, { status });
  }
  return NextResponse.json(out.result);
}
