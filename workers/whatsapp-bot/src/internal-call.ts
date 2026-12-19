/**
 * Verificación común de las llamadas app→bot por service binding (chat web y probador del admin):
 * método, tamaño, firma HMAC con la clave derivada de cada ruta y nonce de un solo uso.
 */
import { BOT_NONCE_HEADER, BOT_SIGNATURE_HEADER, BOT_TIMESTAMP_HEADER, isUsableSecret, verifyBotRequest } from "./internal-signature.ts";

/** Host del service binding `WHATSAPP_BOT`: estas rutas no se atienden desde el dominio público del bot. */
export const INTERNAL_HOST = "whatsapp-bot";

export interface SignedCallDeps {
  secrets: readonly string[];
  /** true si el nonce es nuevo; false si ya se usó (repetición). */
  claimNonce: (nonce: string, nowMs: number) => Promise<boolean>;
  nowMs: number;
}

export interface SignedCallRules {
  deriveKey: (secret: string) => string;
  maxBytes: number;
  /** Cómo se mide el cuerpo ya leído; por defecto, caracteres. */
  measure?: (raw: string) => number;
}

export const failJson = (status: number, code: string): Response => Response.json({ ok: false, code }, { status });

export const utf8Bytes = (raw: string): number => new TextEncoder().encode(raw).byteLength;

export async function readSignedBody(req: Request, deps: SignedCallDeps, rules: SignedCallRules): Promise<{ raw: string } | { fail: Response }> {
  if (req.method !== "POST") return { fail: failJson(405, "method_not_allowed") };
  if (Number(req.headers.get("content-length") ?? 0) > rules.maxBytes) return { fail: failJson(413, "too_large") };
  const raw = await req.text();
  if ((rules.measure ?? ((r: string) => r.length))(raw) > rules.maxBytes) return { fail: failJson(413, "too_large") };

  const nonce = req.headers.get(BOT_NONCE_HEADER);
  const check = verifyBotRequest({
    secrets: deps.secrets.filter(isUsableSecret).map(rules.deriveKey),
    method: req.method,
    path: new URL(req.url).pathname,
    body: raw,
    timestamp: req.headers.get(BOT_TIMESTAMP_HEADER),
    signature: req.headers.get(BOT_SIGNATURE_HEADER),
    nonce,
    nowMs: deps.nowMs,
  });
  if (!check.ok || !nonce) return { fail: failJson(401, "unauthorized") };
  // Se reclama recién con la firma válida: nadie sin el secreto llena la tabla de nonces.
  if (!(await deps.claimNonce(nonce, deps.nowMs))) return { fail: failJson(401, "unauthorized") };
  return { raw };
}
