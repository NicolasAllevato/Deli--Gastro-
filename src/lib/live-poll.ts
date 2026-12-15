/**
 * Etapa 4 del corte: reemplazo de Supabase Realtime por consulta de versión
 * cada 5 s (opción 1 elegida por el usuario). Un único poller por topic, compartido por todas
 * las pantallas que lo escuchan, y una sola petición por ciclo con todos los topics, con la misma interfaz que el canal de Broadcast:
 * - onPing: la versión cambió (como el aviso "changed").
 * - onReconnect: la consulta volvió a responder después de fallar (como la reconexión).
 * La primera respuesta solo fija la versión de base: no dispara un refresco.
 */
export const VERSION_POLL_MS = 5_000;

/** Versiones de varios topics en una sola petición. */
export type FetchVersions = (topics: string[]) => Promise<Record<string, number>>;

/** Tope de topics por petición (el mismo que acepta el endpoint). */
const MAX_TOPICS_PER_REQUEST = 10;

interface Poller {
  pings: Set<() => void>;
  reconnects: Set<() => void>;
  version: number | null;
  failing: boolean;
}

export interface VersionPollerOptions {
  fetchVersions: FetchVersions;
  intervalMs?: number;
  /** Saltea la consulta (p. ej. pestaña oculta). */
  paused?: () => boolean;
}

export function createVersionPollers({ fetchVersions, intervalMs = VERSION_POLL_MS, paused = () => false }: VersionPollerOptions) {
  const pollers = new Map<string, Poller>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let baselinePending = false;

  async function pollChunk(chunk: Array<[string, Poller]>): Promise<void> {
    let versions: Record<string, number>;
    try {
      versions = await fetchVersions(chunk.map(([topic]) => topic));
    } catch {
      for (const [, p] of chunk) p.failing = true;
      return;
    }
    for (const [topic, p] of chunk) {
      if (pollers.get(topic) !== p) continue;
      const next = Number(versions[topic] ?? 0);
      const recovered = p.failing;
      p.failing = false;
      const changed = p.version !== null && next !== p.version;
      p.version = next;
      if (recovered) p.reconnects.forEach((fn) => fn());
      else if (changed) p.pings.forEach((fn) => fn());
    }
  }

  /** Consulta ya mismo los topics pedidos (todos si no se indican): una petición por cada 10. */
  async function poll(only?: Array<[string, Poller]>): Promise<void> {
    if (paused()) return;
    const targets = only ?? [...pollers];
    const chunks: Array<Array<[string, Poller]>> = [];
    for (let i = 0; i < targets.length; i += MAX_TOPICS_PER_REQUEST) chunks.push(targets.slice(i, i + MAX_TOPICS_PER_REQUEST));
    await Promise.all(chunks.map(pollChunk));
  }

  /** Los topics recién suscritos fijan su base juntos, en una sola petición, aunque se suscriban uno tras otro. */
  function scheduleBaseline(): void {
    if (baselinePending) return;
    baselinePending = true;
    void Promise.resolve().then(() => {
      baselinePending = false;
      return poll([...pollers].filter(([, p]) => p.version === null && !p.failing));
    });
  }

  function subscribe(topic: string, onPing: () => void, onReconnect: () => void): () => void {
    let p = pollers.get(topic);
    if (!p) {
      p = { pings: new Set(), reconnects: new Set(), version: null, failing: false };
      pollers.set(topic, p);
      timer ??= setInterval(() => void poll(), intervalMs);
      scheduleBaseline();
    }
    const current = p;
    current.pings.add(onPing);
    current.reconnects.add(onReconnect);
    return () => {
      current.pings.delete(onPing);
      current.reconnects.delete(onReconnect);
      if (current.pings.size > 0 || pollers.get(topic) !== current) return;
      pollers.delete(topic);
      if (pollers.size === 0 && timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
    };
  }

  return { subscribe, size: () => pollers.size, pollNow: () => poll() };
}

/** Consulta real contra /api/live/version (solo navegador): todos los topics en una petición. */
export async function fetchLiveVersions(topics: string[]): Promise<Record<string, number>> {
  const res = await fetch(`/api/live/version?topics=${encodeURIComponent(topics.join(","))}`, { cache: "no-store", credentials: "same-origin" });
  if (!res.ok) throw new Error(`live ${res.status}`);
  const json = (await res.json()) as { versions?: Record<string, number> };
  return json.versions ?? {};
}
