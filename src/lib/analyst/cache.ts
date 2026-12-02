/** Caché corta en memoria (por instancia del Worker) para no repetir la misma consulta en unos segundos. */
export class TtlCache {
  private readonly entries = new Map<string, { at: number; value: unknown }>();
  private readonly now: () => number;
  private readonly maxEntries: number;

  constructor(now: () => number = Date.now, maxEntries = 200) {
    this.now = now;
    this.maxEntries = maxEntries;
  }

  async getOrLoad<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
    if (ttlMs > 0) {
      const hit = this.entries.get(key);
      if (hit && this.now() - hit.at < ttlMs) return hit.value as T;
    }
    const value = await load();
    if (ttlMs > 0) {
      if (this.entries.size >= this.maxEntries) this.entries.delete(this.entries.keys().next().value as string);
      this.entries.set(key, { at: this.now(), value });
    }
    return value;
  }
}

/** Memoiza una carga perezosa (una sola lectura por consulta, aunque varias herramientas la pidan). */
export function once<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined;
  return () => (pending ??= load());
}
