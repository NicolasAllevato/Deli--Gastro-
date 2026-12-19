/**
 * POST /internal/web-chat: el chat del portal cliente le pregunta al agente del bot.
 * Solo lo llama la app (service binding), con la misma firma HMAC que los endpoints internos bot→app
 * (`src/lib/bot-internal/signature.ts`) pero en sentido contrario: la app firma y este Worker verifica, con una clave derivada
 * del secreto (`deriveWebChatKey`) para que las firmas de un sentido no valgan en el otro.
 */
import { MAX_BODY_BYTES, deriveWebChatKey } from "./internal-signature.ts";
import { INTERNAL_HOST, failJson, readSignedBody, type SignedCallDeps } from "./internal-call.ts";
import type { WebChatResult } from "./bot/web-chat.ts";

export const WEB_CHAT_PATH = "/internal/web-chat";
export const WEB_CHAT_MAX_MESSAGE = 2000;
export const WEB_CHAT_HOST = INTERNAL_HOST;
export const isWebChatRequest = (url: URL): boolean => url.pathname === WEB_CHAT_PATH && url.hostname === WEB_CHAT_HOST;
const CLIENT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export interface WebChatRouteDeps extends SignedCallDeps {
  run: (clientId: string, message: string) => Promise<WebChatResult>;
}

const fail = failJson;

export async function handleWebChat(req: Request, deps: WebChatRouteDeps): Promise<Response> {
  const signed = await readSignedBody(req, deps, { deriveKey: deriveWebChatKey, maxBytes: MAX_BODY_BYTES });
  if ("fail" in signed) return signed.fail;
  const raw = signed.raw;

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return fail(400, "bad_body");
  }
  const { clientId, message } = (body ?? {}) as { clientId?: unknown; message?: unknown };
  if (typeof clientId !== "string" || !CLIENT_ID_RE.test(clientId)) return fail(400, "bad_body");
  if (typeof message !== "string" || !message.trim() || message.length > WEB_CHAT_MAX_MESSAGE) return fail(400, "bad_body");

  try {
    const result = await deps.run(clientId, message.trim());
    return Response.json({ ok: true, reply: result.reply, handoff: result.handoff });
  } catch (error: unknown) {
    console.error("[whatsapp-bot] chat web con error", error instanceof Error ? error.message : "error");
    return fail(502, "agent_failed");
  }
}
