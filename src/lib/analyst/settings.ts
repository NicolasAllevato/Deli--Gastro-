import { DEFAULT_MODEL, modeloVigente } from "../agent/openai.ts";

export interface AnalystSettings {
  orchestratorModel: string;
  specialistModel: string;
  maxTokens: number;
  maxSeconds: number;
  maxSpecialists: number;
  cacheSeconds: number;
  /** Tope de gasto estimado por día (USD) para todas las consultas del analista. */
  dailyCapUsd: number;
}

const usd = (value: unknown, min: number, max: number, fallback: number): number => {
  if (value === null || value === undefined || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

const clamp = (value: unknown, min: number, max: number, fallback: number): number => {
  if (value === null || value === undefined || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
};
const model = (value: unknown, fallback: string): string =>
  typeof value === "string" && /^[\w.:-]{1,60}$/.test(value.trim()) ? modeloVigente(value.trim()) : fallback;

/** Ajustes del analista en `global_config` (claves analista_*); sin ellas usa el modelo del agente. */
export function analystSettingsFrom(config: Record<string, unknown>): AnalystSettings {
  const base = model(config.agente_modelo, DEFAULT_MODEL);
  return {
    orchestratorModel: model(config.analista_modelo_orquestador, base),
    specialistModel: model(config.analista_modelo_especialistas, base),
    maxTokens: clamp(config.analista_max_tokens, 5_000, 200_000, 40_000),
    maxSeconds: clamp(config.analista_max_segundos, 10, 120, 50),
    maxSpecialists: clamp(config.analista_max_especialistas, 1, 5, 5),
    cacheSeconds: clamp(config.analista_cache_segundos, 0, 600, 90),
    dailyCapUsd: usd(config.analista_tope_diario_usd, 0.05, 100, 1),
  };
}
