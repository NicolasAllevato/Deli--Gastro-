/**
 * POST /internal/test-chat: el probador del admin conversa con el agente de WhatsApp.
 * Igual que `/internal/web-chat` (solo service binding, firma HMAC con nonce), pero con una clave derivada propia
 * (`deriveTestChatKey`): una firma del chat web del portal no sirve acá.
 */
import { deriveTestChatKey } from "./internal-signature.ts";
import { INTERNAL_HOST, failJson, readSignedBody, utf8Bytes, type SignedCallDeps } from "./internal-call.ts";
import type { TestChatMessage, TestChatResult } from "./bot/test-chat.ts";

export const TEST_CHAT_PATH = "/internal/test-chat";
export const TEST_CHAT_MAX_MESSAGES = 40;
export const TEST_CHAT_MAX_MESSAGE_LENGTH = 2000;
/**
 * 40 mensajes de 2000 caracteres: con emojis o escapes de JSON cada uno puede pesar hasta ~12 KB en el cuerpo.
 * Se mide en bytes, no en caracteres.
 */
export const TEST_CHAT_MAX_BODY_BYTES = TEST_CHAT_MAX_MESSAGES * 12_000 + 4096;
export const isTestChatRequest = (url: URL): boolean => url.pathname === TEST_CHAT_PATH && url.hostname === INTERNAL_HOST;

export interface TestChatRouteDeps extends SignedCallDeps {
  run: (history: TestChatMessage[]) => Promise<TestChatResult>;
}

/** Hasta 40 mensajes de user/assistant, con texto, de a lo sumo 2000 caracteres, y el último del cliente; null si algo no cierra. */
export function parseTestChatHistory(body: unknown): TestChatMessage[] | null {
  const history = (body as { history?: unknown } | null)?.history;
  if (!Array.isArray(history) || history.length < 1 || history.length > TEST_CHAT_MAX_MESSAGES) return null;
  const clean: TestChatMessage[] = [];
  for (const item of history) {
    const { role, content } = (item ?? {}) as { role?: unknown; content?: unknown };
    if (role !== "user" && role !== "assistant") return null;
    if (typeof content !== "string" || content.length > TEST_CHAT_MAX_MESSAGE_LENGTH || !content.trim()) return null;
    clean.push({ role, content: content.trim() });
  }
  return clean.at(-1)?.role === "user" ? clean : null;
}

export async function handleTestChat(req: Request, deps: TestChatRouteDeps): Promise<Response> {
  const signed = await readSignedBody(req, deps, { deriveKey: deriveTestChatKey, maxBytes: TEST_CHAT_MAX_BODY_BYTES, measure: utf8Bytes });
  if ("fail" in signed) return signed.fail;

  let body: unknown;
  try {
    body = JSON.parse(signed.raw);
  } catch {
    return failJson(400, "bad_body");
  }
  const history = parseTestChatHistory(body);
  if (!history) return failJson(400, "bad_body");

  try {
    const result = await deps.run(history);
    return Response.json({ ok: true, replies: result.replies, outcome: result.outcome, handoff: result.handoff });
  } catch (error: unknown) {
    console.error("[whatsapp-bot] probador con error", error instanceof Error ? error.message : "error");
    return failJson(502, "agent_failed");
  }
}
