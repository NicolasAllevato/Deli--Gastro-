import { isDemoMode } from "@/lib/demo/mode";

// Fallback en memoria (dev, build, tests, demo y cuando el Durable Object falla).
interface MemoryEntry {
  timestamps: number[];
  windowMs: number;
}

const MEMORY_PURGE_THRESHOLD = 1_000;
const MEMORY_HARD_CAP = 10_000;
const DURABLE_OBJECT_TIMEOUT_MS = 1_500;

const memoryStore = new Map<string, MemoryEntry>();

function purgeMemory(now: number): void {
  for (const [key, entry] of memoryStore) {
    const last = entry.timestamps[entry.timestamps.length - 1];
    if (last === undefined || now - last >= entry.windowMs) memoryStore.delete(key);
  }
  // Un barrido sin claves vencidas no alcanza si todas siguen vivas: se descartan las más viejas.
  for (const key of memoryStore.keys()) {
    if (memoryStore.size <= MEMORY_HARD_CAP) break;
    memoryStore.delete(key);
  }
}

function rateLimitMemory(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  if (memoryStore.size >= MEMORY_PURGE_THRESHOLD) purgeMemory(now);
  const timestamps = (memoryStore.get(key)?.timestamps ?? []).filter((t) => now - t < windowMs);
  if (timestamps.length >= limit) return false;
  timestamps.push(now);
  // delete + set deja la clave al final del Map: el tope duro descarta primero las menos usadas.
  memoryStore.delete(key);
  memoryStore.set(key, { timestamps, windowMs });
  return true;
}

export interface RateLimiterStub {
  hit(max: number, windowMs: number): Promise<boolean>;
}

export interface RateLimiterBinding {
  idFromName(name: string): unknown;
  get(id: unknown): RateLimiterStub;
}

async function cloudflareBinding(): Promise<RateLimiterBinding | null> {
  try {
    const { getCloudflareContext } = await import("@opennextjs/cloudflare");
    const binding = (getCloudflareContext().env as { RATE_LIMITER?: RateLimiterBinding }).RATE_LIMITER;
    return binding && typeof binding.idFromName === "function" ? binding : null;
  } catch {
    return null;
  }
}

let missingBindingWarned = false;

function warnMissingBinding(): void {
  if (missingBindingWarned || process.env.NODE_ENV !== "production") return;
  missingBindingWarned = true;
  console.error("[rate-limit] Falta el binding RATE_LIMITER, se usa el límite en memoria");
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timeout")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export interface RateLimitDeps {
  getBinding: () => Promise<RateLimiterBinding | null>;
  timeoutMs: number;
}

export async function rateLimitWith(
  deps: RateLimitDeps,
  identifier: string,
  max: number,
  windowMs: number,
): Promise<boolean> {
  // El contador es por IP *y* por tipo de límite: así el polling de lecturas
  // (200/min) no consume el cupo de las escrituras (10/min) de la misma IP.
  const key = `${identifier}|${max}|${windowMs}`;

  // E2E: toda la suite sale de 127.0.0.1 y agota el cupo de escrituras. Solo en modo demo
  // (datos en memoria), nunca contra datos reales.
  if (isDemoMode() && process.env.E2E_SIN_RATE_LIMIT === "1") return true;
  if (isDemoMode()) return rateLimitMemory(key, max, windowMs);

  const binding = await deps.getBinding();
  if (!binding) {
    warnMissingBinding();
    return rateLimitMemory(key, max, windowMs);
  }

  // Un limitador caído o lento no puede tirar abajo cada ruta que lo usa (login, pedidos, etc.).
  try {
    const stub = binding.get(binding.idFromName(key));
    return await withTimeout(stub.hit(max, windowMs), deps.timeoutMs);
  } catch (error: unknown) {
    // La clave lleva la IP: no va al log, tampoco dentro del mensaje del error.
    const reason = error instanceof Error ? error.name : "desconocido";
    console.error(`[rate-limit] Durable Object no disponible (${reason}), se usa el límite en memoria`);
    return rateLimitMemory(key, max, windowMs);
  }
}

/** `true` si el pedido entra en el cupo, `false` si está limitado. */
export function rateLimit(identifier: string, max: number, windowMs: number): Promise<boolean> {
  return rateLimitWith(
    { getBinding: cloudflareBinding, timeoutMs: DURABLE_OBJECT_TIMEOUT_MS },
    identifier,
    max,
    windowMs,
  );
}

export { getClientIp } from "@/utils/client-ip";
