import { z } from "zod";

const workerResponseSchema = z.object({
  success: z.literal(true),
  key: z.string(),
  url: z.string().url(),
});

export interface UploadsWorkerConfig {
  /** URL pública del Worker (dev local). Vacía si se usa solo el service binding `UPLOADS`. */
  url: string;
  token: string;
}

/** Forma mínima del service binding `UPLOADS` (Fetcher de Cloudflare). */
export interface UploadsBinding {
  fetch: (request: Request) => Promise<Response>;
}

/**
 * Devuelve la config del Worker `uploads`. Requiere el token y, además, `UPLOADS_WORKER_URL`
 * o el binding `UPLOADS` (que se resuelve recién al subir; ver `getUploadsBinding`).
 */
export function getUploadsWorkerConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
  hasBinding = false,
): UploadsWorkerConfig | null {
  const url = env.UPLOADS_WORKER_URL?.trim() ?? "";
  const token = env.UPLOADS_WORKER_TOKEN?.trim();
  if (!token || (!url && !hasBinding)) return null;
  return { url: url.replace(/\/$/, ""), token };
}

/** Binding `UPLOADS` (service binding al Worker `uploads`). Fuera de Cloudflare devuelve null. */
export async function getUploadsBinding(): Promise<UploadsBinding | null> {
  try {
    const { getCloudflareContext } = await import("@opennextjs/cloudflare");
    const binding = (getCloudflareContext().env as { UPLOADS?: UploadsBinding }).UPLOADS;
    return binding && typeof binding.fetch === "function" ? binding : null;
  } catch (error: unknown) {
    if (process.env.NODE_ENV === "production") {
      console.warn("[uploads] binding UPLOADS no disponible", error instanceof Error ? error.name : "desconocido");
    }
    return null;
  }
}

/** Config lista para usar: considera el binding `UPLOADS` si existe (producción) o `UPLOADS_WORKER_URL` (dev). */
export async function resolveUploadsWorkerConfig(): Promise<UploadsWorkerConfig | null> {
  return getUploadsWorkerConfig(process.env, (await getUploadsBinding()) !== null);
}

const UPLOAD_TIMEOUT_MS = 15_000;

/**
 * Sube la imagen al Worker `uploads` (binding R2) y devuelve su URL pública.
 * Con el binding `UPLOADS` llama por service binding; si no existe, usa `UPLOADS_WORKER_URL`.
 */
export async function uploadViaWorker(
  config: UploadsWorkerConfig,
  bytes: ArrayBuffer,
  contentType: string,
  fetchImpl: typeof fetch = fetch,
  resolveBinding: () => Promise<UploadsBinding | null> = getUploadsBinding,
): Promise<string> {
  const baseHeaders = { authorization: `Bearer ${config.token}`, "content-type": contentType };
  const init: RequestInit = {
    method: "POST",
    headers: baseHeaders,
    body: bytes,
    signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
  };
  const binding = await resolveBinding();
  if (!binding && !config.url) throw new Error("Worker de uploads sin configurar (falta binding UPLOADS o UPLOADS_WORKER_URL).");
  const res = binding
    ? await binding.fetch(
        new Request("https://uploads/upload", {
          ...init,
          headers: { ...baseHeaders, "content-length": String(bytes.byteLength) },
        }),
      )
    : await fetchImpl(`${config.url}/upload`, init);
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const message =
      body && typeof body === "object" && "error" in body && typeof body.error === "string"
        ? body.error
        : `Worker de uploads respondió ${res.status}.`;
    throw new Error(message);
  }
  return workerResponseSchema.parse(body).url;
}
