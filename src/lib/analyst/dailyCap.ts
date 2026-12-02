/**
 * Tope diario de gasto del analista. Se acumula en `global_config.analista_uso_diario` ({ day, usd }): sin tabla nueva.
 * Es una estimación (tokens x precio mezclado) y las consultas simultáneas pueden pasarse un poco; alcanza para frenar un abuso.
 */
export const USAGE_KEY = "analista_uso_diario";

export interface DailyUsage {
  day: string;
  usd: number;
}

export interface UsageStore {
  read(): Promise<unknown>;
  write(value: DailyUsage): Promise<void>;
}

/** Día calendario de Buenos Aires (UTC-3, sin horario de verano). */
export const dayKeyAR = (now: Date): string => new Date(now.getTime() - 3 * 3_600_000).toISOString().slice(0, 10);

function parseUsage(raw: unknown, today: string): DailyUsage {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      value = null;
    }
  }
  const v = value as Partial<DailyUsage> | null;
  const usd = Number(v?.usd);
  return v && v.day === today && Number.isFinite(usd) && usd >= 0 ? { day: today, usd } : { day: today, usd: 0 };
}

export async function checkDailyCap(store: UsageStore, capUsd: number, now: Date): Promise<{ allowed: boolean; usedUsd: number }> {
  const usage = parseUsage(await store.read(), dayKeyAR(now));
  return { allowed: usage.usd < capUsd, usedUsd: usage.usd };
}

export async function addUsage(store: UsageStore, usd: number, now: Date): Promise<DailyUsage> {
  const current = parseUsage(await store.read(), dayKeyAR(now));
  const next = { day: current.day, usd: Math.round((current.usd + Math.max(0, usd)) * 10_000) / 10_000 };
  await store.write(next);
  return next;
}
