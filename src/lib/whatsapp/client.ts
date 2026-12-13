import type { MetaTemplatePayload } from "./templates.ts";

// v21.0 se da de baja el 21/01/2027; v26.0 es la vigente (julio 2026).
const GRAPH_URL = "https://graph.facebook.com/v26.0";
const REQUEST_TIMEOUT_MS = 10_000;

export interface WhatsAppCredentials {
  accessToken: string;
  phoneNumberId: string;
  /** Cuenta de WhatsApp Business: necesaria para administrar plantillas. */
  wabaId?: string;
  /** App de Meta: la necesita la subida de la imagen de cabecera de una plantilla (Resumable Upload API). */
  appId?: string;
}

export class WhatsAppApiError extends Error {
  readonly status: number;
  /** Código de error de Meta (`error.code`), si lo informó: distingue un número inválido de un límite de tasa o un token vencido. */
  readonly code?: number;

  constructor(status: number, message: string, code?: number) {
    super(message);
    this.name = "WhatsAppApiError";
    this.status = status;
    if (code !== undefined) this.code = code;
  }
}

export interface PhoneInfo {
  display_phone_number: string;
  verified_name: string;
  quality_rating?: string;
}

export interface WabaInfo {
  id: string;
  name?: string;
  owner_business_info?: { id?: string; name?: string };
}

export interface TemplateInfo {
  name: string;
  status: string;
  category: string;
  language: string;
}

export interface DownloadedMedia {
  mimeType: string;
  data: ArrayBuffer;
}

/** Esperas entre reintentos de errores transitorios: 2 reintentos (1 s y 3 s). */
export const RETRY_DELAYS_MS: readonly number[] = [1_000, 3_000];

/**
 * ¿Vale la pena reintentar? Solo red/timeout (el fetch falló sin respuesta), HTTP 5xx y 429.
 * Un 4xx de Meta (token, permisos, parámetros, code usado) nunca se reintenta.
 */
export function isTransientError(error: unknown): boolean {
  if (error instanceof WhatsAppApiError) return error.status >= 500 || error.status === 429;
  if (error instanceof TypeError) return true;
  return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Ejecuta `fn` y, si falla con un error transitorio, la reintenta tras cada espera de `delays`. */
export async function retryTransient<T>(fn: () => Promise<T>, delays: readonly number[] = RETRY_DELAYS_MS): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (error: unknown) {
      const wait = delays[attempt];
      if (wait === undefined || !isTransientError(error)) throw error;
      await sleep(wait);
    }
  }
}

interface GraphError {
  error?: { message?: string; code?: number };
}

const codeOf = (json: GraphError): number | undefined => (typeof json.error?.code === "number" ? json.error.code : undefined);

/** Meta: "Recipient phone number not in allowed list" (lista de destinatarios del número de prueba). */
const NOT_ALLOWED_CODE = "131030";

/**
 * Celulares de Argentina: WhatsApp los informa con el 9 (549 + 10 dígitos), pero la lista de destinatarios
 * permitidos del número de prueba de Meta los guarda sin el 9. Devuelve la variante sin 9, o null.
 */
export function argentinaWithoutNine(to: string): string | null {
  return /^549\d{10}$/.test(to) ? `54${to.slice(3)}` : null;
}

/** Cliente mínimo de la WhatsApp Cloud API. `fetchImpl` se inyecta para poder probarlo. */
export function createWhatsAppClient(
  creds: WhatsAppCredentials,
  fetchImpl: typeof fetch = fetch,
  options: { retryDelaysMs?: readonly number[] } = {},
) {
  const authHeaders = { Authorization: `Bearer ${creds.accessToken}` };

  /** `retry` es opt-in: solo los pasos de vinculación (idempotentes) reintentan errores transitorios. */
  function call<T>(url: string, init: RequestInit = {}, retry = false): Promise<T> {
    return retry ? retryTransient(() => callOnce<T>(url, init), options.retryDelaysMs) : callOnce<T>(url, init);
  }

  async function callOnce<T>(url: string, init: RequestInit): Promise<T> {
    const res = await fetchImpl(url, {
      ...init,
      headers: { ...authHeaders, ...(init.headers as Record<string, string> | undefined) },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const json = (await res.json().catch(() => ({}))) as T & GraphError;
    if (!res.ok) throw new WhatsAppApiError(res.status, json.error?.message ?? `Error ${res.status} de WhatsApp`, codeOf(json));
    return json;
  }

  function requireWaba(): string {
    if (!creds.wabaId) throw new WhatsAppApiError(400, "Falta el WABA ID para administrar plantillas.");
    return creds.wabaId;
  }

  async function send(to: string, message: Record<string, unknown>): Promise<string> {
    try {
      return await sendOnce(to, message);
    } catch (error: unknown) {
      const alt = argentinaWithoutNine(to);
      if (alt && error instanceof WhatsAppApiError && error.message.includes(NOT_ALLOWED_CODE)) {
        return sendOnce(alt, message);
      }
      throw error;
    }
  }

  async function sendOnce(to: string, message: Record<string, unknown>): Promise<string> {
    const json = await call<{ messages?: Array<{ id: string }> }>(`${GRAPH_URL}/${creds.phoneNumberId}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", to, ...message }),
    });
    const wamid = json.messages?.[0]?.id;
    if (!wamid) throw new WhatsAppApiError(502, "WhatsApp no devolvió el id del mensaje.");
    return wamid;
  }

  return {
    /** Texto libre: solo se entrega dentro de la ventana de 24 h del cliente. */
    sendText: (to: string, body: string) =>
      send(to, { type: "text", text: { body, preview_url: false } }),

    /** Documento por link público (p. ej. la carta en PDF); misma ventana de 24 h y mismo reintento sin el 9. */
    sendDocument: (to: string, link: string, filename: string, caption?: string) =>
      send(to, { type: "document", document: { link, filename, ...(caption ? { caption } : {}) } }),

    /** Plantilla aprobada; `bodyParams` completan {{1}}, {{2}}... del cuerpo y `headerImageUrl` (https público) la cabecera con imagen. */
    sendTemplate: (to: string, name: string, language: string, bodyParams: readonly string[] = [], headerImageUrl?: string) =>
      send(to, {
        type: "template",
        template: {
          name,
          language: { code: language },
          components: [
            ...(headerImageUrl ? [{ type: "header", parameters: [{ type: "image", image: { link: headerImageUrl } }] }] : []),
            ...(bodyParams.length > 0 ? [{ type: "body", parameters: bodyParams.map((text) => ({ type: "text", text })) }] : []),
          ],
        },
      }),

    /**
     * Sube una imagen con la Resumable Upload API y devuelve el handle que Meta pide como ejemplo de la cabecera al crear una
     * plantilla. Necesita el App ID de la app de Meta (Conexión de WhatsApp).
     */
    async uploadHeaderImage(data: ArrayBuffer, mimeType: string, fileName: string): Promise<string> {
      if (!creds.appId) throw new WhatsAppApiError(400, "Falta el App ID de Meta: cargalo en Comunicación → Conexión para poder subir la imagen de la plantilla.");
      const session = await call<{ id?: string }>(
        `${GRAPH_URL}/${creds.appId}/uploads?${new URLSearchParams({ file_name: fileName, file_length: String(data.byteLength), file_type: mimeType })}`,
        { method: "POST" },
      );
      if (!session.id) throw new WhatsAppApiError(502, "Meta no abrió la subida de la imagen.");
      const done = await call<{ h?: string }>(`${GRAPH_URL}/${session.id}`, {
        method: "POST",
        headers: { Authorization: `OAuth ${creds.accessToken}`, file_offset: "0", "Content-Type": mimeType },
        body: data,
      });
      if (!done.h) throw new WhatsAppApiError(502, "Meta no devolvió el identificador de la imagen.");
      return done.h;
    },

    /** Plantillas de la cuenta con su estado de aprobación (APPROVED, PENDING, REJECTED...). */
    async listTemplates(): Promise<TemplateInfo[]> {
      const json = await call<{ data?: TemplateInfo[] }>(
        `${GRAPH_URL}/${requireWaba()}/message_templates?fields=name,status,category,language&limit=100`,
      );
      return (json.data ?? []).map(({ name, status, category, language }) => ({ name, status, category, language }));
    },

    /** Crea una plantilla; queda PENDING hasta que Meta la apruebe. */
    createTemplate: (payload: MetaTemplatePayload) =>
      call<{ id: string; status: string; category: string }>(`${GRAPH_URL}/${requireWaba()}/message_templates`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }),

    getPhoneInfo: () =>
      call<PhoneInfo>(`${GRAPH_URL}/${creds.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating`),

    /** Datos de la cuenta de WhatsApp Business: confirma que el WABA ID y el token coinciden. */
    getWabaInfo: () => call<WabaInfo>(`${GRAPH_URL}/${requireWaba()}?fields=id,name`),

    /** Id del portfolio (business) dueño de la cuenta de WhatsApp, o null si Meta no lo informa. */
    async getWabaOwnerBusinessId(): Promise<string | null> {
      const info = await call<WabaInfo>(`${GRAPH_URL}/${requireWaba()}?fields=id,name,owner_business_info`);
      return info.owner_business_info?.id ? String(info.owner_business_info.id) : null;
    },

    /** ¿La app recibe los eventos de la cuenta? Sin esto el webhook se verifica pero no llegan mensajes. */
    async isAppSubscribed(): Promise<boolean> {
      const json = await call<{ data?: unknown[] }>(`${GRAPH_URL}/${requireWaba()}/subscribed_apps`);
      return (json.data ?? []).length > 0;
    },

    /** Suscribe la app (la del token) a la cuenta para recibir mensajes en el webhook. */
    subscribeApp: () =>
      call<{ success?: boolean }>(`${GRAPH_URL}/${requireWaba()}/subscribed_apps`, { method: "POST" }, true),

    /** Registra el número en la Cloud API con el PIN de verificación en dos pasos (6 dígitos). */
    async registerPhone(pin: string): Promise<void> {
      if (!/^\d{6}$/.test(pin)) throw new WhatsAppApiError(400, "El PIN tiene que ser de 6 dígitos.");
      await call(`${GRAPH_URL}/${creds.phoneNumberId}/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messaging_product: "whatsapp", pin }),
      }, true);
    },

    /** Descarga un archivo recibido (p. ej. un audio), rechazando los que superan `maxBytes`. */
    async downloadMedia(mediaId: string, maxBytes: number): Promise<DownloadedMedia> {
      const info = await call<{ url: string; mime_type: string; file_size?: number }>(`${GRAPH_URL}/${mediaId}`);
      if (typeof info.file_size === "number" && info.file_size > maxBytes) {
        throw new WhatsAppApiError(413, "El archivo es demasiado grande.");
      }
      const res = await fetchImpl(info.url, { headers: authHeaders, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      if (!res.ok) throw new WhatsAppApiError(res.status, "No se pudo descargar el archivo.");
      const data = await res.arrayBuffer();
      if (data.byteLength > maxBytes) throw new WhatsAppApiError(413, "El archivo es demasiado grande.");
      return { mimeType: info.mime_type, data };
    },
  };
}

export type WhatsAppClient = ReturnType<typeof createWhatsAppClient>;

/** Reintenta solo si `fn` lanza (no hubo respuesta); una respuesta HTTP, buena o mala, se devuelve tal cual. */
async function retryTransientNetwork<T>(fn: () => Promise<T>, delays: readonly number[]): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (error: unknown) {
      const wait = delays[attempt];
      if (wait === undefined) throw error;
      await sleep(wait);
    }
  }
}

export interface CodeExchange {
  appId: string;
  appSecret: string;
  /** Código que devuelve FB.login en el flujo Embedded Signup (un solo uso, vence en minutos). */
  code: string;
}

/** Canjea el código de Embedded Signup por el token de acceso del negocio (flujo SDK JS: sin redirect_uri). */
export async function exchangeCodeForToken(
  { appId, appSecret, code }: CodeExchange,
  fetchImpl: typeof fetch = fetch,
  retryDelaysMs: readonly number[] = RETRY_DELAYS_MS,
): Promise<string> {
  const params = new URLSearchParams({ client_id: appId, client_secret: appSecret, code });
  // El code es de un solo uso: solo se reintenta si el fetch falló antes de recibir respuesta (red/timeout);
  // cualquier respuesta de Meta, incluso un error, corta el reintento.
  const res = await retryTransientNetwork(
    () => fetchImpl(`${GRAPH_URL}/oauth/access_token?${params}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }),
    retryDelaysMs,
  );
  const json = (await res.json().catch(() => ({}))) as { access_token?: string } & GraphError;
  if (!res.ok) throw new WhatsAppApiError(res.status, json.error?.message ?? `Error ${res.status} de Meta`);
  if (!json.access_token) throw new WhatsAppApiError(502, "Meta no devolvió el token de acceso.");
  return json.access_token;
}

export interface WabaPhoneNumber {
  id: string;
  display_phone_number?: string;
}

/** Números de una WABA (para resolver el phone_number_id cuando Meta solo informa el waba_id). */
export async function listWabaPhoneNumbers(
  { accessToken, wabaId }: { accessToken: string; wabaId: string },
  fetchImpl: typeof fetch = fetch,
): Promise<WabaPhoneNumber[]> {
  const res = await fetchImpl(`${GRAPH_URL}/${wabaId}/phone_numbers?fields=id,display_phone_number&limit=25`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const json = (await res.json().catch(() => ({}))) as { data?: WabaPhoneNumber[] } & GraphError;
  if (!res.ok) throw new WhatsAppApiError(res.status, json.error?.message ?? `Error ${res.status} de Meta`);
  return (json.data ?? []).filter((n) => typeof n.id === "string");
}

/**
 * WABAs a las que el token tiene acceso (granular_scopes de debug_token). Se usa cuando Meta no informó los ids.
 * Prefiere el scope de administración; si no está, el de mensajería.
 */
export async function discoverWabaIds(
  { appId, appSecret, accessToken }: { appId: string; appSecret: string; accessToken: string },
  fetchImpl: typeof fetch = fetch,
): Promise<string[]> {
  const params = new URLSearchParams({ input_token: accessToken, access_token: `${appId}|${appSecret}` });
  const res = await fetchImpl(`${GRAPH_URL}/debug_token?${params}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  const json = (await res.json().catch(() => ({}))) as {
    data?: { granular_scopes?: Array<{ scope?: string; target_ids?: unknown }> };
  } & GraphError;
  if (!res.ok) throw new WhatsAppApiError(res.status, json.error?.message ?? `Error ${res.status} de Meta`);
  const scopes = json.data?.granular_scopes ?? [];
  const pick = (name: string) => scopes.find((s) => s.scope === name && Array.isArray(s.target_ids));
  const found = pick("whatsapp_business_management") ?? pick("whatsapp_business_messaging");
  const ids = (found?.target_ids as unknown[] | undefined) ?? [];
  return [...new Set(ids.map(String).filter((id) => /^\d{5,32}$/.test(id)))];
}

/** Portfolio (business) dueño de una WABA, consultado con un token suelto (antes de guardar nada). */
export async function getWabaOwnerBusinessId(
  { accessToken, wabaId }: { accessToken: string; wabaId: string },
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const res = await fetchImpl(`${GRAPH_URL}/${wabaId}?fields=id,name,owner_business_info`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const json = (await res.json().catch(() => ({}))) as WabaInfo & GraphError;
  if (!res.ok) throw new WhatsAppApiError(res.status, json.error?.message ?? `Error ${res.status} de Meta`);
  return json.owner_business_info?.id ? String(json.owner_business_info.id) : null;
}
