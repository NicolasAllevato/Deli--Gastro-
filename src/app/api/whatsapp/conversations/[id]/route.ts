import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/utils/db/admin";
import { guardAdmin } from "@/lib/auth/adminGuard";
import { clientFor, loadWhatsAppSettings } from "@/lib/whatsapp/config";
import { WhatsAppApiError } from "@/lib/whatsapp/client";
import { OpenWAApiError, createOpenWAClient, openwaConfigFromEnv } from "@/lib/whatsapp/openwa";
import { chooseManualSender, OPENWA_SEND_FAILED } from "@/lib/whatsapp/manual-sender";
import { safeError } from "@/lib/whatsapp/privacy";
import { insertWithSender } from "@/lib/whatsapp/sender";
import { WHATSAPP_PROVIDER_KEY, parseWhatsAppProvider } from "@/lib/whatsapp/provider";

const idSchema = z.string().uuid();
const patchSchema = z.object({ humanTakeover: z.boolean() }).strict();
const sendSchema = z.object({ text: z.string().trim().min(1, "Escribí un mensaje").max(1000) }).strict();

const THREAD_LIMIT = 100;
/** WhatsApp solo deja escribir texto libre durante las 24 h posteriores al último mensaje del cliente. */
const WINDOW_MS = 24 * 60 * 60 * 1000;

type Ctx = { params: Promise<{ id: string }> };

async function parseId(ctx: Ctx) {
  const id = idSchema.safeParse((await ctx.params).id);
  return id.success ? id.data : null;
}

const invalidId = () => NextResponse.json({ error: "Conversación inválida." }, { status: 400 });

/** Mensajes de una conversación, del más viejo al más nuevo. */
export async function GET(req: NextRequest, ctx: Ctx) {
  const denied = await guardAdmin(req, 120);
  if (denied) return denied;
  const id = await parseId(ctx);
  if (!id) return invalidId();

  const db = createAdminClient();
  const { data: conversation } = await db.from("wa_conversations").select("*").eq("id", id).maybeSingle();
  if (!conversation) return NextResponse.json({ error: "Conversación no encontrada." }, { status: 404 });

  const { data: messages } = await db
    .from("wa_messages")
    // «*» y no la lista de columnas: `sender` no existe hasta aplicar la 0054.
    .select("*")
    .eq("conversation_id", id)
    .order("created_at", { ascending: false })
    .limit(THREAD_LIMIT);

  return NextResponse.json({
    conversation: {
      id,
      phone: conversation.client_phone,
      humanTakeover: conversation.human_takeover,
      botPausedUntil: conversation.bot_paused_until ?? null,
    },
    messages: [...(messages ?? [])].reverse().map((m) => ({
      id: m.id, direction: m.direction, type: m.type, body: m.body, status: m.status, tokens: m.tokens, created_at: m.created_at, sender: m.sender ?? null,
    })),
  });
}

/** "Tomar el control": el agente deja de responder esta conversación (o vuelve a hacerlo). */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  const denied = await guardAdmin(req, 60);
  if (denied) return denied;
  const id = await parseId(ctx);
  if (!id) return invalidId();

  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Body inválido." }, { status: 400 });

  const { data, error } = await createAdminClient()
    .from("wa_conversations")
    // Devolver el chat al agente también levanta la pausa por eco; tomarlo no la toca.
    .update(parsed.data.humanTakeover ? { human_takeover: true } : { human_takeover: false, bot_paused_until: null })
    .eq("id", id)
    .select("id, human_takeover, bot_paused_until")
    .maybeSingle();
  if (error) return NextResponse.json({ error: "No se pudo actualizar la conversación." }, { status: 500 });
  if (!data) return NextResponse.json({ error: "Conversación no encontrada." }, { status: 404 });
  return NextResponse.json({ id: data.id, humanTakeover: data.human_takeover, botPausedUntil: data.bot_paused_until ?? null });
}

/** Respuesta manual del local, dentro de la ventana de 24 h. */
export async function POST(req: NextRequest, ctx: Ctx) {
  const denied = await guardAdmin(req, 30);
  if (denied) return denied;
  const id = await parseId(ctx);
  if (!id) return invalidId();

  const parsed = sendSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Body inválido." }, { status: 400 });
  }

  const db = createAdminClient();
  const { data: conversation } = await db.from("wa_conversations").select("*").eq("id", id).maybeSingle();
  if (!conversation) return NextResponse.json({ error: "Conversación no encontrada." }, { status: 404 });

  const lastInbound = conversation.last_inbound_at ? new Date(conversation.last_inbound_at).getTime() : 0;
  if (Date.now() - lastInbound > WINDOW_MS) {
    return NextResponse.json(
      { error: "Pasaron más de 24 h desde el último mensaje del cliente: solo se puede escribir con una plantilla." },
      { status: 409 },
    );
  }

  // Con proveedor "openwa" (solo pruebas) la respuesta sale por el número conectado por QR; sin config no hay fallback a Meta.
  const { data: providerRow } = await db.from("global_config").select("value").eq("key", WHATSAPP_PROVIDER_KEY).maybeSingle();
  const provider = parseWhatsAppProvider(providerRow?.value);
  const choice = chooseManualSender(
    provider,
    provider === "openwa" ? openwaConfigFromEnv() : null,
    provider === "meta" ? clientFor(await loadWhatsAppSettings(db)) : null,
  );
  if (!choice.ok) return NextResponse.json({ error: choice.error }, { status: choice.status });
  const wa = choice.via === "openwa" ? createOpenWAClient(choice.config) : choice.client;

  try {
    const wamid = await wa.sendText(conversation.client_phone, parsed.data.text);
    await insertWithSender("local", (extra) => db.from("wa_messages").insert({
      conversation_id: id, wamid, direction: "out", type: "text", body: parsed.data.text, ...extra,
    }));
    return NextResponse.json({ ok: true });
  } catch (error: unknown) {
    console.error("[conversations] envío manual", safeError(error));
    const message = error instanceof OpenWAApiError
      ? OPENWA_SEND_FAILED
      : error instanceof WhatsAppApiError
        ? error.message
        : "No se pudo enviar el mensaje.";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
