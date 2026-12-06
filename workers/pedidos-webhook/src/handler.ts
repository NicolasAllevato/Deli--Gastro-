import { z } from "zod";
import { executeD1Plan } from "../../../src/lib/data/plan-sql.ts";
import type { SqlDatabase } from "../../../src/lib/data/sql.ts";
import { claimNonce } from "../../../src/lib/data/bot-nonces.ts";

export interface Env {
  /** Base D1 `deli-gastro`. */
  DB?: SqlDatabase;
  /** Secreto compartido para firmar el body (HMAC-SHA256, header `x-webhook-signature`). */
  WEBHOOK_SECRET?: string;
  /** "1" acepta la firma vieja (solo del body, sin timestamp ni nonce). Por defecto se exige anti-replay. */
  ALLOW_LEGACY_SIGNATURE?: string;
}

/** Ventana del timestamp firmado (±5 min). El nonce se recuerda un poco más que la ventana completa. */
export const REPLAY_WINDOW_MS = 5 * 60 * 1000;
const NONCE_TTL_SECONDS = 11 * 60;
const NONCE_RE = /^[A-Za-z0-9_-]{16,128}$/;

const SYSTEM = { kind: "system", reason: "pedidos-webhook" } as const;
const ORDER_STATUSES = ["Recibidos", "En Preparación", "En Camino", "Finalizados", "Cancelado"] as const;

const orderPayloadSchema = z.object({
  client_id: z.string().uuid().nullable().optional(),
  status: z.enum(ORDER_STATUSES).default("Recibidos"),
  items_desc: z.string().min(1),
  total: z.number().nonnegative(),
});
type OrderPayload = z.infer<typeof orderPayloadSchema>;

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function verifySignature(body: string, signatureHeader: string | null, secret: string): Promise<boolean> {
  // Sin secreto configurado se rechaza todo (falla cerrado).
  if (!signatureHeader || !secret || !/^[0-9a-f]{64}$/i.test(signatureHeader)) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const bytes = new Uint8Array(signatureHeader.match(/.{2}/g)!.map((b) => parseInt(b, 16)));
  return crypto.subtle.verify("HMAC", key, bytes, new TextEncoder().encode(body));
}

async function writeD1(db: SqlDatabase, order: OrderPayload): Promise<{ data: unknown } | { error: string }> {
  const result = await executeD1Plan(db, SYSTEM, {
    table: "orders",
    action: "insert",
    columns: "*",
    filters: [],
    order: [],
    limit: null,
    payload: order,
    onConflict: "",
    returning: true,
    count: false,
    head: false,
    single: "none",
  });
  return result.error ? { error: `${result.error.code}` } : { data: result.data };
}

/**
 * Anti-replay: la firma cubre `${timestamp}.${nonce}.${body}` (HMAC-SHA256 hex en x-webhook-signature), con
 * x-webhook-timestamp (segundos o milisegundos Unix, de 10 a 13 dígitos, ±5 min) y x-webhook-nonce (único por evento). El nonce se registra en
 * la tabla D1 bot_nonces (prefijo "pw:"): un evento capturado no se puede reenviar.
 * Con ALLOW_LEGACY_SIGNATURE=1 y sin esos headers se acepta la firma vieja del body.
 */
async function checkAuth(request: Request, rawBody: string, env: Env, nowMs: number): Promise<Response | null> {
  const secret = env.WEBHOOK_SECRET ?? "";
  const signature = request.headers.get("x-webhook-signature");
  const ts = request.headers.get("x-webhook-timestamp");
  const nonce = request.headers.get("x-webhook-nonce");
  if (!ts && !nonce && env.ALLOW_LEGACY_SIGNATURE === "1") {
    return (await verifySignature(rawBody, signature, secret)) ? null : json({ error: "Firma inválida." }, 401);
  }
  if (!ts || !nonce || !/^\d{10,13}$/.test(ts) || !NONCE_RE.test(nonce)) return json({ error: "Firma inválida." }, 401);
  if (!(await verifySignature(`${ts}.${nonce}.${rawBody}`, signature, secret))) return json({ error: "Firma inválida." }, 401);
  const tsMs = ts.length <= 10 ? Number(ts) * 1000 : Number(ts);
  if (Math.abs(nowMs - tsMs) > REPLAY_WINDOW_MS) return json({ error: "Timestamp fuera de ventana." }, 401);
  if (!env.DB) return json({ error: "Configuración incompleta." }, 500);
  if (!(await claimNonce(env.DB, `pw:${nonce}`, nowMs, NONCE_TTL_SECONDS))) return json({ error: "Evento repetido." }, 409);
  return null;
}

/** Recibe eventos de pedidos firmados y los guarda en D1. */
export async function handleOrderWebhook(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return json({ error: "Método no permitido." }, 405);

  const rawBody = await request.text();
  const denied = await checkAuth(request, rawBody, env, Date.now());
  if (denied) return denied;

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return json({ error: "JSON inválido." }, 400);
  }
  const parsed = orderPayloadSchema.safeParse(body);
  if (!parsed.success) return json({ error: "Payload inválido.", details: parsed.error.flatten() }, 400);

  if (!env.DB) return json({ error: "Configuración incompleta." }, 500);
  const out = await writeD1(env.DB, parsed.data);
  if ("error" in out) {
    console.error("[pedidos-webhook] escritura", out.error);
    return json({ error: "Error al guardar el pedido." }, 502);
  }
  return json({ success: true, data: out.data }, 201);
}
