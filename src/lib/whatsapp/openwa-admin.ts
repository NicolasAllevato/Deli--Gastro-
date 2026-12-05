import { z } from "zod";
import { OpenWAApiError, type OpenWAConfig } from "./openwa.ts";
import { maskPhone } from "./privacy.ts";

// Administración de la sesión de OpenWA desde el panel (estado, QR y webhook). Solo servidor: la API key no sale al navegador.

const REQUEST_TIMEOUT_MS = 15_000;

/** Webhook del Worker del bot al que OpenWA entrega los eventos. */
export const OPENWA_WEBHOOK_URL = "https://bot.la-gambeta.com/openwa/webhook";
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
  action: "created" | "updated";
}

const sessionSchema = z.object({
  status: z.string().optional(),
  phone: z.string().nullish(),
  pushName: z.string().nullish(),
});
const qrSchema = z.object({ qrCode: z.string().nullish(), status: z.string().optional() });
const webhookListSchema = z.array(z.object({ id: z.union([z.string(), z.number()]), url: z.string().optional() }));

/** Solo imágenes embebidas en base64: nada de URLs externas ni de otros esquemas dentro de un `<img>`. */
const IMAGE_DATA_URL = /^data:image\/(png|jpeg|svg\+xml);base64,[A-Za-z0-9+/=]+$/;

export function createOpenWAAdmin(cfg: OpenWAConfig, fetchImpl: typeof fetch = fetch) {
  const sessionPath = `/api/sessions/${encodeURIComponent(cfg.sessionId)}`;
  const headers = { "Content-Type": "application/json", "X-API-Key": cfg.apiKey };

  async function call(path: string, init: RequestInit = {}): Promise<unknown> {
    const res = await fetchImpl(`${cfg.url}${path}`, { ...init, headers, cache: "no-store", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    const json = (await res.json().catch(() => ({}))) as { message?: string | string[] };
    if (!res.ok) {
      const detail = Array.isArray(json.message) ? json.message.join(", ") : json.message;
      throw new OpenWAApiError(res.status, detail ?? `Error ${res.status} de OpenWA`);
    }
    return json;
  }

  async function session(): Promise<SessionInfo> {
    const parsed = sessionSchema.parse(await call(sessionPath));
    return { status: normalizeSessionState(parsed.status), phone: parsed.phone ? maskPhone(parsed.phone) : null, pushName: parsed.pushName ?? null };
  }

  async function qr(): Promise<QrInfo> {
    const parsed = qrSchema.parse(await call(`${sessionPath}/qr`));
    const image = parsed.qrCode && IMAGE_DATA_URL.test(parsed.qrCode) ? parsed.qrCode : null;
    return { status: normalizeSessionState(parsed.status), image };
  }

  /**
   * Apunta el webhook de la sesión al bot. SUPUESTO (no verificado contra la instancia real): se actualiza con
   * `PATCH /api/webhooks/{id}` y se crea con `POST /api/sessions/{id}/webhooks` (cuerpo {url, events, secret}).
   */
  async function setWebhook(secret: string, url: string = OPENWA_WEBHOOK_URL): Promise<WebhookSetup> {
    const body = JSON.stringify({ url, events: OPENWA_WEBHOOK_EVENTS, secret, active: true });
    const existing = webhookListSchema.parse(await call(`${sessionPath}/webhooks`)).find((w) => w.url === url);
    if (existing) {
      await call(`/api/webhooks/${encodeURIComponent(String(existing.id))}`, { method: "PATCH", body });
      return { action: "updated" };
    }
    await call(`${sessionPath}/webhooks`, { method: "POST", body });
    return { action: "created" };
  }

  return { session, qr, setWebhook };
}
