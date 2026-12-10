/**
 * POST /internal/web-chat: el chat del portal cliente le pregunta al agente del bot.
 * Solo lo llama la app (service binding), con la misma firma HMAC que los endpoints internos bot→app
 * (`src/lib/bot-internal/signature.ts`) pero en sentido contrario: la app firma y este Worker verifica, con una clave derivada
 * del secreto (`deriveWebChatKey`) para que las firmas de un sentido no valgan en el otro.
 */
import { BOT_NONCE_HEADER, BOT_SIGNATURE_HEADER, BOT_TIMESTAMP_HEADER, MAX_BODY_BYTES, deriveWebChatKey, isUsableSecret, verifyBotRequest } from "../../../src/lib/bot-internal/signature.ts";
import type { WebChatResult } from "./bot/web-chat.ts";

export const WEB_CHAT_PATH = "/internal/web-chat";
export const WEB_CHAT_MAX_MESSAGE = 2000;
/** Host del service binding `WHATSAPP_BOT`: la ruta no se atiende desde el dominio público del bot. */
export const WEB_CHAT_HOST = "whatsapp-bot";
export const isWebChatRequest = (url: URL): boolean => url.pathname === WEB_CHAT_PATH && url.hostname === WEB_CHAT_HOST;
const CLIENT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export interface WebChatRouteDeps {
  secrets: readonly string[];
  /** true si el nonce es nuevo; false si ya se usó (repetición). */
  claimNonce: (nonce: string, nowMs: number) => Promise<boolean>;
  run: (clientId: string, message: string) => Promise<WebChatResult>;
  nowMs: number;
}

const fail = (status: number, code: string): Response => Response.json({ ok: false, code }, { status });

export async function handleWebChat(req: Request, deps: WebChatRouteDeps): Promise<Response> {
  if (req.method !== "POST") return fail(405, "method_not_allowed");
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return fail(413, "too_large");
  const raw = await req.text();
  if (raw.length > MAX_BODY_BYTES) return fail(413, "too_large");

  const nonce = req.headers.get(BOT_NONCE_HEADER);
  const check = verifyBotRequest({
    secrets: deps.secrets.filter(isUsableSecret).map(deriveWebChatKey),
    method: req.method,
    path: new URL(req.url).pathname,
    body: raw,
    timestamp: req.headers.get(BOT_TIMESTAMP_HEADER),
    signature: req.headers.get(BOT_SIGNATURE_HEADER),
    nonce,
    nowMs: deps.nowMs,
  });
  if (!check.ok || !nonce) return fail(401, "unauthorized");
  // Se reclama recién con la firma válida: nadie sin el secreto llena la tabla de nonces.
  if (!(await deps.claimNonce(nonce, deps.nowMs))) return fail(401, "unauthorized");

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
