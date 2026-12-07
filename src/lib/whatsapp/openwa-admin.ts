import { z } from "zod";
import { OpenWAApiError, type OpenWAConfig } from "./openwa.ts";
import { normalizePhone } from "./phone.ts";
import { maskPhone } from "./privacy.ts";

// Administración de la sesión de OpenWA desde el panel (estado, QR y webhook). Solo servidor: la API key no sale al navegador.

const REQUEST_TIMEOUT_MS = 15_000;

/** Webhook del Worker del bot al que OpenWA entrega los eventos (respaldo si no hay OPENWA_WEBHOOK_URL). */
export const OPENWA_WEBHOOK_URL = "https://bot.la-gambeta.com/openwa/webhook";

/** URL de destino del webhook: la de `OPENWA_WEBHOOK_URL` si es https; si no, la del bot. */
export function openwaWebhookUrl(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const value = env.OPENWA_WEBHOOK_URL?.trim();
  return value && value.startsWith("https://") ? value : OPENWA_WEBHOOK_URL;
}
export const OPENWA_WEBHOOK_EVENTS = ["message.received", "message.sent", "message.ack"] as const;

export const SESSION_STATES = ["qr_ready", "connected", "disconnected", "initializing", "authenticating", "failed", "desconocido"] as const;
export type SessionState = (typeof SESSION_STATES)[number];

/** `ready` es como lo llama OpenWA internamente a una sesión conectada; lo no reconocido es "desconocido". */
export function normalizeSessionState(raw: unknown): SessionState {
  if (raw === "ready") return "connected";
  return SESSION_STATES.find((s) => s === raw && s !== "desconocido") ?? "desconocido";
}

export interface SessionInfo {
  status: SessionState;
  /** Número conectado, enmascarado (***1234). */
  phone: string | null;
  pushName: string | null;
}

export interface QrInfo {
  status: SessionState;
  /** Data URL de la imagen; null si OpenWA no la dio o vino en otro formato. */
  image: string | null;
}

export interface WebhookSetup {
  /** Webhooks viejos de la sesión que se borraron. */
  removed: number;
  /** Prueba del webhook: `ok` si OpenWA informó éxito; `botStatus` es el código con que respondió el bot (403 si el proveedor es meta). */
  tested: { ok: boolean; botStatus: number | null };
}

const sessionSchema = z.object({
  status: z.string().optional(),
  phone: z.string().nullish(),
  pushName: z.string().nullish(),
});
const qrSchema = z.object({ qrCode: z.string().nullish(), status: z.string().optional() });
const testResultSchema = z.object({ success: z.boolean().optional(), statusCode: z.number().optional() });
const webhookItem = z.object({ id: z.union([z.string(), z.number()]), url: z.string().optional() });
/** OpenWA devuelve un array plano; se acepta también `{ data: [...] }`. */
const webhookListSchema = z.union([z.array(webhookItem), z.object({ data: z.array(webhookItem) }).transform((o) => o.data)]);

/** Solo PNG/JPEG en base64 (sin SVG, que puede llevar scripts) y con tope de tamaño dentro de un `<img>`. */
const IMAGE_DATA_URL = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]{1,270000}$/;

export function createOpenWAAdmin(cfg: OpenWAConfig, fetchImpl: typeof fetch = fetch) {
  const sessionPath = `/api/sessions/${encodeURIComponent(cfg.sessionId)}`;
  const headers = { "Content-Type": "application/json", "X-API-Key": cfg.apiKey };

  async function call(path: string, init: RequestInit = {}): Promise<unknown> {
    const res = await fetchImpl(`${cfg.url}${path}`, { ...init, headers, cache: "no-store", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    // El mensaje remoto no se propaga (va a logs): solo el código.
    if (!res.ok) throw new OpenWAApiError(res.status, `Error ${res.status} de OpenWA`);
    return res.json().catch(() => ({}));
  }

  async function session(): Promise<SessionInfo> {
    const parsed = sessionSchema.parse(await call(sessionPath));
    return { status: normalizeSessionState(parsed.status), phone: parsed.phone ? maskPhone(parsed.phone) : null, pushName: parsed.pushName ?? null };
  }

  /**
   * Número crudo (solo dígitos) de la sesión, solo si está conectada. Es únicamente para armar el enlace wa.me del chat
   * del portal: no se devuelve al navegador ni se loguea (`session()` es la que lo enmascara).
   */
  async function connectedPhone(): Promise<string | null> {
    const parsed = sessionSchema.parse(await call(sessionPath));
    if (normalizeSessionState(parsed.status) !== "connected") return null;
    return parsed.phone ? normalizePhone(parsed.phone) || null : null;
  }

  async function qr(): Promise<QrInfo> {
    const parsed = qrSchema.parse(await call(`${sessionPath}/qr`));
    const image = parsed.qrCode && IMAGE_DATA_URL.test(parsed.qrCode) ? parsed.qrCode : null;
    return { status: normalizeSessionState(parsed.status), image };
  }

  /**
   * Deja UN solo webhook en la sesión, el del bot: borra con DELETE todos los existentes (los ajenos, que podrían
   * desviar los mensajes a otro destino, y el propio viejo), crea el nuevo y lo prueba. Procedimiento verificado en
   * la instancia: DELETE /api/sessions/{s}/webhooks/{id} (204) + POST /api/sessions/{s}/webhooks {url, events, secret}
   * + POST /api/sessions/{s}/webhooks/{id}/test (200 {success, statusCode}; statusCode es lo que respondió el bot).
   */
  async function setWebhook(secret: string, url: string = OPENWA_WEBHOOK_URL): Promise<WebhookSetup> {
    const existing = webhookListSchema.parse(await call(`${sessionPath}/webhooks`));
    for (const hook of existing) await call(`${sessionPath}/webhooks/${encodeURIComponent(String(hook.id))}`, { method: "DELETE" });
    const created = z.object({ id: z.union([z.string(), z.number()]) }).parse(
      await call(`${sessionPath}/webhooks`, { method: "POST", body: JSON.stringify({ url, events: OPENWA_WEBHOOK_EVENTS, secret }) }),
    );
    const testBody = await call(`${sessionPath}/webhooks/${encodeURIComponent(String(created.id))}/test`, { method: "POST" }).catch(() => null);
    const parsedTest = testResultSchema.safeParse(testBody);
    const tested = parsedTest.success ? { ok: parsedTest.data.success === true, botStatus: parsedTest.data.statusCode ?? null } : { ok: false, botStatus: null };
    return { removed: existing.length, tested };
  }

  /** Arranca una sesión desconectada (`POST /api/sessions/{id}/start`). */
  async function start(): Promise<void> {
    await call(`${sessionPath}/start`, { method: "POST" });
  }

  return { session, connectedPhone, qr, start, setWebhook };
}
