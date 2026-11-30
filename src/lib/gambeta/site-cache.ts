/** Caché corta de la lectura del sitio, para no golpearlo en cada visita a «Cartas del sitio». Solo guarda lecturas exitosas. */
export interface SiteCache<T> {
  get(load: () => Promise<T>): Promise<T>;
  clear(): void;
}

export function createSiteCache<T>(ttlMs: number, now: () => number = Date.now): SiteCache<T> {
  let entry: { at: number; value: T } | null = null;
  let inflight: Promise<T> | null = null;
  return {
    async get(load) {
      if (entry && now() - entry.at < ttlMs) return entry.value;
      // Lecturas simultáneas comparten el mismo pedido al sitio.
      inflight ??= load()
        .then((value) => {
          entry = { at: now(), value };
          return value;
        })
        .finally(() => {
          inflight = null;
        });
      return inflight;
    },
    clear() {
      entry = null;
    },
  };
}
