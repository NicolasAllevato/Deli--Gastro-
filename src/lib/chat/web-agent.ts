import { z } from "zod";
import { BOT_NONCE_HEADER, deriveWebChatKey, BOT_SIGNATURE_HEADER, BOT_TIMESTAMP_HEADER, isUsableSecret, signBotRequest } from "../bot-internal/signature.ts";
import { cleanEnv } from "../clean-env.ts";

export const WEB_CHAT_PATH = "/internal/web-chat";
export const WEB_AGENT_TIMEOUT_MS = 12_000;

/** Forma mínima del service binding `WHATSAPP_BOT` (Fetcher del Worker del bot). */
export interface WhatsappBotBinding {
  fetch: (request: Request) => Promise<Response>;
}

const replySchema = z.object({ ok: z.literal(true), reply: z.string().min(1), handoff: z.boolean() });

export interface WebAgentDeps {
  binding: WhatsappBotBinding | null;
  secret: string;
  nowMs?: number;
  nonce?: string;
  timeoutMs?: number;
}

export interface WebAgentReply {
  reply: string;
  handoff: boolean;
}

/**
 * Le pregunta al agente del Worker del bot desde el chat del portal (firma HMAC, mismo formato que las llamadas bot→app).
 * Devuelve null ante cualquier falla (sin binding, sin secreto, timeout, respuesta mala): el llamador usa su respuesta de respaldo.
 */
export async function askWebAgent(clientId: string, message: string, deps: WebAgentDeps): Promise<WebAgentReply | null> {
  if (!deps.binding || !isUsableSecret(deps.secret)) return null;
  const body = JSON.stringify({ clientId, message });
  const timestamp = String(Math.floor((deps.nowMs ?? Date.now()) / 1000));
  const nonce = deps.nonce ?? crypto.randomUUID();
  const signature = signBotRequest(deriveWebChatKey(deps.secret), { timestamp, nonce, method: "POST", path: WEB_CHAT_PATH, body });
  try {
    const res = await deps.binding.fetch(
      new Request(`https://whatsapp-bot${WEB_CHAT_PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json", [BOT_TIMESTAMP_HEADER]: timestamp, [BOT_NONCE_HEADER]: nonce, [BOT_SIGNATURE_HEADER]: signature },
        body,
        signal: AbortSignal.timeout(deps.timeoutMs ?? WEB_AGENT_TIMEOUT_MS),
      }),
    );
    if (!res.ok) return null;
    const parsed = replySchema.safeParse(await res.json());
    return parsed.success ? { reply: parsed.data.reply, handoff: parsed.data.handoff } : null;
  } catch (error: unknown) {
    console.warn("[chat] agente del bot no disponible", error instanceof Error ? error.name : "desconocido");
    return null;
  }
}

/** Binding `WHATSAPP_BOT` y secreto compartido en Cloudflare; fuera de Cloudflare (tests, demo) el binding es null. */
export async function webAgentDepsFromEnv(): Promise<WebAgentDeps> {
  const secret = cleanEnv(process.env.BOT_INTERNAL_SECRET);
  try {
    const { getCloudflareContext } = await import("@opennextjs/cloudflare");
    const binding = (getCloudflareContext().env as { WHATSAPP_BOT?: WhatsappBotBinding }).WHATSAPP_BOT;
    return { binding: binding && typeof binding.fetch === "function" ? binding : null, secret };
  } catch {
    return { binding: null, secret };
  }
}
