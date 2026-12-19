/**
 * Límite de intentos por ventana deslizante aproximada (lógica pura, sin Cloudflare).
 * Cuenta la ventana actual y pondera la anterior según cuánto de la actual ya pasó,
 * igual que `Ratelimit.slidingWindow` de Upstash.
 */

export const MAX_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface LimiterStorage {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  deleteAll(): Promise<void>;
  setAlarm(at: number): Promise<void>;
}

interface LimiterState {
  /** Índice de la ventana actual: floor(ahora / windowMs). */
  window: number;
  windowMs: number;
  current: number;
  previous: number;
}

const STATE_KEY = "s";

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** Pasa a la ventana `window` arrastrando solo lo que todavía pesa. */
function rolledTo(state: LimiterState, window: number): LimiterState {
  if (state.window === window) return state;
  const previous = state.window === window - 1 ? state.current : 0;
  return { ...state, window, current: 0, previous };
}

export class LimiterCore {
  private readonly storage: LimiterStorage;
  private readonly now: () => number;
  // El storage real ya serializa, pero con await entre leer y escribir otro hit podría colarse
  // en cualquier otro storage; la cola garantiza que dos hits simultáneos no pasen el tope.
  private queue: Promise<unknown> = Promise.resolve();

  constructor(storage: LimiterStorage, now: () => number = Date.now) {
    this.storage = storage;
    this.now = now;
  }

  hit(max: number, windowMs: number): Promise<boolean> {
    if (!isPositiveInt(max)) return Promise.reject(new RangeError("max inválido"));
    if (!isPositiveInt(windowMs) || windowMs > MAX_WINDOW_MS) {
      return Promise.reject(new RangeError("windowMs inválido"));
    }
    const run = this.queue.then(() => this.hitNow(max, windowMs));
    this.queue = run.catch(() => undefined);
    return run;
  }

  async alarm(): Promise<void> {
    const state = await this.storage.get<LimiterState>(STATE_KEY);
    if (!state) return;
    const expiresAt = (state.window + 2) * state.windowMs;
    if (this.now() >= expiresAt) {
      await this.storage.deleteAll();
      return;
    }
    await this.storage.setAlarm(expiresAt);
  }

  private async hitNow(max: number, windowMs: number): Promise<boolean> {
    const now = this.now();
    const window = Math.floor(now / windowMs);
    const stored = await this.storage.get<LimiterState>(STATE_KEY);
    const usable = stored && stored.windowMs === windowMs ? stored : undefined;
    const state = rolledTo(usable ?? { window, windowMs, current: 0, previous: 0 }, window);

    const elapsed = (now - window * windowMs) / windowMs;
    const used = Math.floor(state.previous * (1 - elapsed)) + state.current;
    // Un rechazo no suma ni escribe: el atacante no extiende su propio bloqueo.
    if (used >= max) return false;

    await this.storage.put(STATE_KEY, { ...state, current: state.current + 1 });
    // Solo al abrir una ventana: la alarma borra el objeto cuando ya nada pesa.
    if (!usable || usable.window !== window) await this.storage.setAlarm((window + 2) * windowMs);
    return true;
  }
}
