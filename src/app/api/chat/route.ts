import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/utils/db/server";
import { rateLimit, getClientIp } from "@/utils/rate-limit";
import { rejectCrossOrigin } from "@/lib/auth/requireRole";
import { isDemoMode } from "@/lib/demo/mode";
import { buildDemoReply } from "@/lib/demo/chatbot";
import { readBotWhatsappNumberCached } from "@/lib/whatsapp/bot-number";
import { chatUnavailableReply, whatsappUrlFromBotNumber } from "@/lib/chat-unavailable";
import { createAdminClient } from "@/utils/db/admin";
import { getClientByUserId } from "@/lib/orders-server";
import { askWebAgent, webAgentDepsFromEnv } from "@/lib/chat/web-agent";

const MAX_MESSAGE_LENGTH = 2000;
const AGENT_MAX_CHARS = 500;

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

    const client = await getClientByUserId(createAdminClient(), user.id);
    const withinLimits = client && (await rateLimit(`chat:user:${user.id}`, 10, 60_000)) && (await rateLimit(`chat:day:${user.id}`, 100, 86_400_000));
    if (client && !withinLimits) return NextResponse.json({ error: "Demasiadas solicitudes. Intentá en un momento." }, { status: 429 });
    const answer = client ? await askWebAgent(client.id, message.slice(0, AGENT_MAX_CHARS), await webAgentDepsFromEnv()) : null;
    const botNumber = await readBotWhatsappNumberCached();
    if (!answer) return NextResponse.json(chatUnavailableReply(botNumber));
    return NextResponse.json({ reply: answer.reply, whatsappUrl: answer.handoff ? whatsappUrlFromBotNumber(botNumber) : null });

  } catch (error) {
    console.error("Chat API Error:", error instanceof Error ? error.message : "unknown");
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
