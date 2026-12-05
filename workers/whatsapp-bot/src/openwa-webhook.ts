import { isFreshOpenWAEnvelope, parseOpenWAWebhook } from "../../../src/lib/whatsapp/openwa.ts";
import type { EchoContent, SmbEchoEvent } from "../../../src/lib/whatsapp/coexistence.ts";
import type { InboundContent, WebhookEvent } from "../../../src/lib/whatsapp/payload.ts";
import { verifySignature } from "../../../src/lib/whatsapp/signature.ts";

export const OPENWA_SIGNATURE_HEADER = "x-openwa-signature";

export type OpenWAWebhookResult =
  | { ok: true; events: Array<WebhookEvent | SmbEchoEvent> }
  | { ok: false; status: 400 | 401 | 403 | 409; reason: string };

const HEX = /^[0-9a-f]+$/i;

/** OpenWA puede mandar "sha256=<hex>" o el hex pelado: se normaliza al formato que valida `verifySignature`. */
function normalizeSignature(header: string | null): string | null {
  const value = header?.trim();
  if (!value) return null;
  return HEX.test(value) ? `sha256=${value}` : value;
}

function echoContent(content: InboundContent): EchoContent {
  if (content.type === "text") return { type: "text", text: content.text };
  return { type: "unsupported", rawType: content.type === "unsupported" ? content.rawType : content.type };
}

/**
 * Lo que sale del número (escrito en el teléfono) se trata igual que el eco de la app WhatsApp Business:
 * se guarda como saliente y pausa al bot en ese chat.
 */
function asSmbEcho(event: WebhookEvent): WebhookEvent | SmbEchoEvent {
  if (event.kind !== "echo") return event;
  return { kind: "smb_echo", wamid: event.wamid, to: event.to, timestamp: event.timestamp, phoneNumberId: event.phoneNumberId, content: echoContent(event.content) };
}

/**
 * Valida un webhook de OpenWA ya leído como texto: secreto configurado, firma HMAC del cuerpo crudo,
 * JSON válido y fecha dentro de la ventana anti-replay. Falla cerrado en cada paso.
 * Un sobre sin `timestamp` se rechaza igual (409): sin fecha firmada no hay anti-replay posible.
 */
export function checkOpenWAWebhook(rawBody: string, signature: string | null, secret: string | undefined, nowMs: number): OpenWAWebhookResult {
  const key = secret?.trim();
  if (!key) return { ok: false, status: 403, reason: "Webhook not configured" };
  if (!verifySignature(rawBody, normalizeSignature(signature), key)) return { ok: false, status: 401, reason: "Invalid signature" };
  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return { ok: false, status: 400, reason: "Bad request" };
  }
  if (!isFreshOpenWAEnvelope(payload, nowMs)) return { ok: false, status: 409, reason: "Stale or undated event" };
  return { ok: true, events: parseOpenWAWebhook(payload).map(asSmbEcho) };
}
