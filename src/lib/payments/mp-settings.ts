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

export type MpSource = "panel" | "entorno" | null;

interface Resolved {
  value: string;
  source: MpSource;
}

/** Lo guardado desde el panel gana sobre las variables de entorno, que quedan de respaldo. */
function resolve(stored: Map<string, string>, env: Env, key: string, envName: string): Resolved {
  const saved = stored.get(key)?.trim();
  if (saved) return { value: saved, source: "panel" };
  const fromEnv = env[envName]?.trim();
  return fromEnv ? { value: fromEnv, source: "entorno" } : { value: "", source: null };
}

async function readStored(read: StoredReader): Promise<Map<string, string>> {
  try {
    return await read(Object.values(MP_KEYS));
  } catch (error: unknown) {
    console.error("[mp.settings] no se pudo leer lo guardado, se usa el entorno:", error instanceof Error ? error.name : "error");
    return new Map();
  }
}

function configFrom(stored: Map<string, string>, env: Env): MpConfig | null {
  const accessToken = resolve(stored, env, MP_KEYS.accessToken, "MP_ACCESS_TOKEN").value;
  const webhookSecret = resolve(stored, env, MP_KEYS.webhookSecret, "MP_WEBHOOK_SECRET").value;
  const baseUrl = resolve(stored, env, MP_KEYS.publicUrl, "PUBLIC_URL").value;
  return accessToken && webhookSecret && baseUrl ? { accessToken, webhookSecret, baseUrl } : null;
}

/** ¿Se puede cobrar? Sin caché y lanzando si la base falla, para no confundir un error con «sin credenciales». */
export async function mpReadyStrict(env: Env = process.env, read: StoredReader = defaultReader): Promise<boolean> {
  return configFrom(await read(Object.values(MP_KEYS)), env) !== null;
}

const CACHE_TTL_MS = 60_000;
let cache: { at: number; cfg: MpConfig | null } | null = null;

/** Las otras instancias del Worker se enteran de un cambio recién al vencer el TTL. */
function invalidateMpCache(): void {
  cache = null;
}

/** Solo la lectura real (reader por defecto) usa caché: las rutas de cobro y el webhook la llaman en cada pedido. */
export async function loadMpConfig(env: Env = process.env, read: StoredReader = defaultReader): Promise<MpConfig | null> {
  const cacheable = read === defaultReader;
  if (cacheable && cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.cfg;
  const cfg = configFrom(await readStored(read), env);
  if (cacheable) cache = { at: Date.now(), cfg };
  return cfg;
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
  /** De dónde sale cada credencial: lo guardado en el panel, el entorno del servidor o ninguno. */
  tokenSource: MpSource;
  secretSource: MpSource;
  testMode: boolean;
  /** Origen de la app (PUBLIC_URL), null si no está definido: sin él el cobro no se ofrece. */
  baseUrl: string | null;
  ready: boolean;
}

export async function mpStatus(env: Env = process.env, read: StoredReader = defaultReader): Promise<MpStatus> {
  const stored = await readStored(read);
  const token = resolve(stored, env, MP_KEYS.accessToken, "MP_ACCESS_TOKEN");
  const secret = resolve(stored, env, MP_KEYS.webhookSecret, "MP_WEBHOOK_SECRET");
  const baseUrl = resolve(stored, env, MP_KEYS.publicUrl, "PUBLIC_URL");
  return {
    tokenHint: maskSecret(token.value),
    secretHint: maskSecret(secret.value),
    tokenSource: token.source,
    secretSource: secret.source,
    testMode: isTestToken(token.value),
    baseUrl: baseUrl.value || null,
    ready: Boolean(token.value && secret.value && baseUrl.value),
  };
}

export async function saveMpCredentials(input: { accessToken?: string; webhookSecret?: string }): Promise<void> {
  const rows = [
    { key: MP_KEYS.accessToken, value: input.accessToken?.trim() ?? "" },
    { key: MP_KEYS.webhookSecret, value: input.webhookSecret?.trim() ?? "" },
  ].filter((r) => r.value);
  await writeStoredSecrets(createAdminClient(), rows);
  invalidateMpCache();
}

/** No hay DELETE para integration_settings: un valor vacío cuenta como «sin cargar» y deja actuar al entorno. */
export async function clearMpCredentials(): Promise<void> {
  await writeStoredSecrets(createAdminClient(), [
    { key: MP_KEYS.accessToken, value: "" },
    { key: MP_KEYS.webhookSecret, value: "" },
  ]);
  invalidateMpCache();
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
