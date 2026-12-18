/** Cola de subida de fotos de productos: comprime, respeta el límite de /api/upload y reintenta ante 429. Sin DOM: todo se inyecta. */

export const ALLOWED_PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"];
export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;

// /api/upload admite 20 por minuto por IP; se deja margen para otras pestañas del mismo local.
const UPLOADS_PER_MINUTE = 18;
const WINDOW_MS = 60_000;
const CONCURRENCY = 2;
const MAX_RATE_RETRIES = 4;
const DEFAULT_RETRY_MS = 15_000;

export interface PhotoJob {
  key: string;
  productId: string;
  file: File;
  /** Foto ya subida en un intento anterior: solo falta asignarla. */
  uploadedUrl?: string;
}

export type JobState =
  | { phase: "espera" }
  | { phase: "subiendo" }
  | { phase: "lista"; url: string }
  | { phase: "error"; message: string; uploadedUrl?: string };

export interface QueueDeps {
  compress: (file: File) => Promise<File>;
  fetchFn: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  onState: (key: string, state: JobState) => void;
  isCancelled?: () => boolean;
}

class JobError extends Error {
  readonly uploadedUrl?: string;
  constructor(message: string, uploadedUrl?: string) {
    super(message);
    this.uploadedUrl = uploadedUrl;
  }
}

function createPacer(deps: Pick<QueueDeps, "now" | "sleep">) {
  let slots: number[] = [];
  return async () => {
    const now = deps.now();
    slots = slots.filter((t) => t > now - WINDOW_MS);
    const start = slots.length >= UPLOADS_PER_MINUTE ? slots[slots.length - UPLOADS_PER_MINUTE] + WINDOW_MS : now;
    slots.push(Math.max(start, now));
    if (start > now) await deps.sleep(start - now);
  };
}

function retryDelay(res: Response): number {
  const seconds = Number(res.headers.get("retry-after"));
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, WINDOW_MS) : DEFAULT_RETRY_MS;
}

async function readJson<T>(res: Response): Promise<T> {
  return (await res.json().catch(() => ({}))) as T;
}

async function sendWithRetry(
  deps: QueueDeps,
  pace: () => Promise<void>,
  send: () => Promise<Response>,
  limitedMessage: string,
): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    await pace();
    if (deps.isCancelled?.()) throw new JobError("Subida cancelada.");
    const res = await send();
    if (res.status !== 429) return res;
    if (attempt >= MAX_RATE_RETRIES) throw new JobError(limitedMessage);
    await deps.sleep(retryDelay(res));
  }
}

async function uploadFile(job: PhotoJob, deps: QueueDeps, pace: () => Promise<void>): Promise<string> {
  if (!ALLOWED_PHOTO_TYPES.includes(job.file.type)) throw new JobError("Usá JPG, PNG o WEBP.");
  let small: File;
  try {
    small = await deps.compress(job.file);
  } catch (e: unknown) {
    throw new JobError(e instanceof Error ? e.message : "No se pudo preparar la foto.");
  }
  if (small.size > MAX_PHOTO_BYTES) throw new JobError("La foto sigue pesando más de 5 MB después de comprimirla.");
  const res = await sendWithRetry(
    deps,
    pace,
    () => {
      const form = new FormData();
      form.append("file", small);
      return deps.fetchFn("/api/upload", { method: "POST", body: form });
    },
    "Se están subiendo muchas fotos juntas. Probá de nuevo en un minuto.",
  );
  const data = await readJson<{ url?: string; error?: string }>(res);
  if (!res.ok || !data.url) throw new JobError(data.error ?? "No se pudo subir la foto.");
  return data.url;
}

async function assignPhoto(job: PhotoJob, url: string, deps: QueueDeps): Promise<void> {
  const res = await sendWithRetry(
    deps,
    async () => {},
    () =>
      deps.fetchFn("/api/products", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: job.productId, image_url: url }),
      }),
    "La foto se subió pero hay demasiados pedidos juntos para asignarla. Reintentá en un minuto.",
  ).catch((e: unknown) => {
    throw new JobError(e instanceof Error ? e.message : "Se subió pero no se pudo asignar.", url);
  });
  if (res.ok) return;
  const data = await readJson<{ error?: string }>(res);
  throw new JobError(data.error ?? "Se subió pero no se pudo asignar.", url);
}

async function runJob(job: PhotoJob, deps: QueueDeps, pace: () => Promise<void>): Promise<JobState> {
  try {
    deps.onState(job.key, { phase: "subiendo" });
    const url = job.uploadedUrl ?? (await uploadFile(job, deps, pace));
    await assignPhoto(job, url, deps);
    return { phase: "lista", url };
  } catch (e: unknown) {
    if (e instanceof JobError) return { phase: "error", message: e.message, uploadedUrl: e.uploadedUrl ?? job.uploadedUrl };
    return { phase: "error", message: "No hay conexión con el servidor. Revisá internet y reintentá.", uploadedUrl: job.uploadedUrl };
  }
}

/** Procesa las fotos de a dos; devuelve el estado final de cada una (las que no llegaron a empezar por cancelación quedan en espera). */
export async function runPhotoQueue(jobs: readonly PhotoJob[], deps: QueueDeps): Promise<Record<string, JobState>> {
  const results: Record<string, JobState> = {};
  const pace = createPacer(deps);
  let next = 0;
  jobs.forEach((j) => deps.onState(j.key, { phase: "espera" }));

  const worker = async () => {
    while (next < jobs.length && !deps.isCancelled?.()) {
      const job = jobs[next++];
      const state = await runJob(job, deps, pace);
      results[job.key] = state;
      deps.onState(job.key, state);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, worker));
  return results;
}

export interface QueueSummary {
  total: number;
  done: number;
  ok: number;
  failed: number;
  finished: boolean;
}

export function summarize(states: Readonly<Record<string, JobState>>, keys: readonly string[]): QueueSummary {
  const list = keys.map((k) => states[k]).filter((s): s is JobState => Boolean(s));
  const ok = list.filter((s) => s.phase === "lista").length;
  const failed = list.filter((s) => s.phase === "error").length;
  return { total: keys.length, done: ok + failed, ok, failed, finished: keys.length > 0 && ok + failed === keys.length };
}
