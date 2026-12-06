import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/utils/db/server";
import { rateLimit, getClientIp } from "@/utils/rate-limit";
import { rejectCrossOrigin } from "@/lib/auth/requireRole";
import { isDemoMode } from "@/lib/demo/mode";
import { buildDemoReply } from "@/lib/demo/chatbot";
import { createAdminClient } from "@/utils/db/admin";
import { readConfig } from "@/lib/orders-server";
import { chatUnavailableReply } from "@/lib/chat-unavailable";

const MAX_MESSAGE_LENGTH = 2000;

const chatSchema = z.object({
  message: z.string().trim().min(1, "Message is required").max(MAX_MESSAGE_LENGTH, "Message too long"),
});

export async function POST(req: Request) {
  const crossOrigin = rejectCrossOrigin(req);
  if (crossOrigin) return crossOrigin;

  // Autenticación requerida
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!(await rateLimit(getClientIp(req), 30, 60_000))) {
    return NextResponse.json({ error: "Demasiadas solicitudes. Intentá en un momento." }, { status: 429 });
  }

  try {
    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return NextResponse.json({ error: "Body inválido." }, { status: 400 });
    }

    const parsed = chatSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid body" }, { status: 400 });
    }
    const { message } = parsed.data;

    if (isDemoMode()) {
      return NextResponse.json({ reply: await buildDemoReply(user.id, message) });
    }

    const config = await readConfig(createAdminClient()).catch((error: unknown) => {
      console.error("[chat] no se pudo leer la configuración del local:", error instanceof Error ? error.message : "error desconocido");
      return {};
    });
    return NextResponse.json(chatUnavailableReply(config));

  } catch (error) {
    console.error("Chat API Error:", error instanceof Error ? error.message : "unknown");
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
