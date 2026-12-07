export interface CachedNumberReaderOptions {
  read: () => Promise<string | null>;
  onError: (error: unknown) => void;
  now?: () => number;
  timeoutMs?: number;
  okTtlMs?: number;
  failTtlMs?: number;
}

/**
 * Lector con caché en memoria y límite de tiempo. Evita llamar a Meta en cada mensaje del chat: 10 min si hay número,
 * 1 min si no hay o falló (así un corte no se reintenta en cada mensaje). Si la lectura pasa del límite devuelve null.
 */
export function createCachedNumberReader(opts: CachedNumberReaderOptions): () => Promise<string | null> {
  const { read, onError, now = Date.now, timeoutMs = 3_000, okTtlMs = 10 * 60_000, failTtlMs = 60_000 } = opts;
  let cached: { value: string | null; expiresAt: number } | null = null;

  return async () => {
    if (cached && now() < cached.expiresAt) return cached.value;
    let value: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      value = await Promise.race([
        read(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`timeout de ${timeoutMs} ms`)), timeoutMs);
        }),
      ]);
    } catch (error) {
      onError(error);
    } finally {
      clearTimeout(timer);
    }
    cached = { value, expiresAt: now() + (value ? okTtlMs : failTtlMs) };
    return value;
  };
}
