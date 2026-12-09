import { createAdminClient } from "@/utils/db/admin";
import { readStoredSecrets, writeStoredSecrets } from "@/lib/whatsapp/config";
import { maskSecret } from "@/lib/whatsapp/mask";
import { isTestToken } from "./mercadopago.ts";
import type { MpConfig } from "./mp-api.ts";

type Env = Record<string, string | undefined>;
export type StoredReader = (keys: readonly string[]) => Promise<Map<string, string>>;

export const MP_KEYS = {
  accessToken: "mp_access_token",
  webhookSecret: "mp_webhook_secret",
  publicUrl: "mp_public_url",
} as const;

const defaultReader: StoredReader = (keys) => readStoredSecrets(createAdminClient(), keys);

/** Lo guardado desde el panel gana sobre las variables de entorno, que quedan de respaldo. */
export async function loadMpConfig(env: Env = process.env, read: StoredReader = defaultReader): Promise<MpConfig | null> {
  let stored = new Map<string, string>();
  try {
    stored = await read(Object.values(MP_KEYS));
  } catch (error: unknown) {
    console.error("[mp.settings] no se pudo leer lo guardado, se usa el entorno:", error instanceof Error ? error.name : "error");
  }
  const pick = (key: string, envName: string) => stored.get(key)?.trim() || env[envName]?.trim() || "";
  const accessToken = pick(MP_KEYS.accessToken, "MP_ACCESS_TOKEN");
  const webhookSecret = pick(MP_KEYS.webhookSecret, "MP_WEBHOOK_SECRET");
  const baseUrl = pick(MP_KEYS.publicUrl, "PUBLIC_URL");
  return accessToken && webhookSecret && baseUrl ? { accessToken, webhookSecret, baseUrl } : null;
}

const TOKEN_PATTERN = /^(APP_USR|TEST)-[A-Za-z0-9_-]{16,300}$/;
const SECRET_PATTERN = /^[^\s]{8,200}$/;

/** Valida lo que manda el admin; vacío = no cambiar. Devuelve el primer error en español. */
export function validateMpInput(input: { accessToken?: string; webhookSecret?: string }): string | null {
  const token = input.accessToken?.trim();
  if (token && !TOKEN_PATTERN.test(token)) {
    return "El Access Token tiene que empezar con APP_USR- o TEST-, sin espacios, y tener al menos 16 caracteres después.";
  }
  const secret = input.webhookSecret?.trim();
  if (secret && !SECRET_PATTERN.test(secret)) {
    return "La clave secreta del webhook tiene entre 8 y 200 caracteres y no lleva espacios.";
  }
  return null;
}

export interface MpStatus {
  tokenHint: string;
  secretHint: string;
  testMode: boolean;
  /** Origen de la app (PUBLIC_URL), null si no está definido: sin él el cobro no se ofrece. */
  baseUrl: string | null;
  ready: boolean;
}

export async function mpStatus(env: Env = process.env, read: StoredReader = defaultReader): Promise<MpStatus> {
  const cfg = await loadMpConfig(env, read);
  let stored = new Map<string, string>();
  try {
    stored = await read(Object.values(MP_KEYS));
  } catch {
    // Mismo caso que en loadMpConfig: ya se avisó ahí.
  }
  const token = stored.get(MP_KEYS.accessToken)?.trim() || env.MP_ACCESS_TOKEN?.trim() || "";
  const secret = stored.get(MP_KEYS.webhookSecret)?.trim() || env.MP_WEBHOOK_SECRET?.trim() || "";
  return {
    tokenHint: maskSecret(token),
    secretHint: maskSecret(secret),
    testMode: isTestToken(token),
    baseUrl: stored.get(MP_KEYS.publicUrl)?.trim() || env.PUBLIC_URL?.trim() || null,
    ready: cfg !== null,
  };
}

export async function saveMpCredentials(input: { accessToken?: string; webhookSecret?: string }): Promise<void> {
  const rows = [
    { key: MP_KEYS.accessToken, value: input.accessToken?.trim() ?? "" },
    { key: MP_KEYS.webhookSecret, value: input.webhookSecret?.trim() ?? "" },
  ].filter((r) => r.value);
  await writeStoredSecrets(createAdminClient(), rows);
}

/** No hay DELETE para integration_settings: un valor vacío cuenta como «sin cargar» y deja actuar al entorno. */
export async function clearMpCredentials(): Promise<void> {
  await writeStoredSecrets(createAdminClient(), [
    { key: MP_KEYS.accessToken, value: "" },
    { key: MP_KEYS.webhookSecret, value: "" },
  ]);
}

export interface MpConnectionResult {
  ok: boolean;
  message: string;
}

/** Consulta `/users/me` con el token guardado. Nunca devuelve el cuerpo de la respuesta (trae datos de la cuenta). */
export async function testMpConnection(
  env: Env = process.env,
  read: StoredReader = defaultReader,
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response> = fetch,
): Promise<MpConnectionResult> {
  let stored = new Map<string, string>();
  try {
    stored = await read([MP_KEYS.accessToken]);
  } catch {
    return { ok: false, message: "No se pudo leer el Access Token guardado." };
  }
  const token = stored.get(MP_KEYS.accessToken)?.trim() || env.MP_ACCESS_TOKEN?.trim();
  if (!token) return { ok: false, message: "Todavía no hay un Access Token cargado." };
  try {
    const res = await fetchImpl("https://api.mercadopago.com/users/me", {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(8_000),
    });
    if (res.ok) return { ok: true, message: "Mercado Pago aceptó el Access Token." };
    return {
      ok: false,
      message: res.status === 401 || res.status === 403 ? "Mercado Pago rechazó el Access Token." : `Mercado Pago respondió ${res.status}.`,
    };
  } catch {
    return { ok: false, message: "No se pudo contactar a Mercado Pago." };
  }
}
