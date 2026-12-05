import { isFreshOpenWAEnvelope, parseOpenWAWebhook } from "../../../src/lib/whatsapp/openwa.ts";
import type { WebhookEvent } from "../../../src/lib/whatsapp/payload.ts";
import { verifySignature } from "../../../src/lib/whatsapp/signature.ts";

export const OPENWA_SIGNATURE_HEADER = "x-openwa-signature";

export type OpenWAWebhookResult =
  | { ok: true; events: WebhookEvent[] }
  | { ok: false; status: 400 | 401 | 403 | 409; reason: string };

/**
 * Valida un webhook de OpenWA ya leído como texto: secreto configurado, firma HMAC del cuerpo crudo,
 * JSON válido y fecha dentro de la ventana anti-replay. Falla cerrado en cada paso.
 */
export function checkOpenWAWebhook(rawBody: string, signature: string | null, secret: string | undefined, nowMs: number): OpenWAWebhookResult {
  const key = secret?.trim();
  if (!key) return { ok: false, status: 403, reason: "Webhook not configured" };
  if (!verifySignature(rawBody, signature, key)) return { ok: false, status: 401, reason: "Invalid signature" };
  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return { ok: false, status: 400, reason: "Bad request" };
  }
  if (!isFreshOpenWAEnvelope(payload, nowMs)) return { ok: false, status: 409, reason: "Stale or undated event" };
  return { ok: true, events: parseOpenWAWebhook(payload) };
}
