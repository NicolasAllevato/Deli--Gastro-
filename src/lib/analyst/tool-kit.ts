import { z } from "zod";
import type { AgentTool } from "../agent/loop.ts";
import { RANGE_KEYS, RANGE_LABELS, localDateKey, previousBounds, rangeBounds, type Bounds, type RangeKey } from "../reports/range.ts";
import { TtlCache } from "./cache.ts";
import { sanitize } from "./pii.ts";
import type { AnalystSource } from "./types.ts";

/** Períodos del panel más la semana previa completa, que el dueño pide al repreguntar («¿y la anterior?»). */
export type AnalystRange = RangeKey | "previous_7_days";
const ANALYST_RANGES: [AnalystRange, ...AnalystRange[]] = ["previous_7_days", ...RANGE_KEYS];
const LABELS: Record<AnalystRange, string> = { ...RANGE_LABELS, previous_7_days: "Los 7 días anteriores a los últimos 7" };
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export const rangeSchema = z.enum(ANALYST_RANGES);
export const RANGE_PARAM = {
  type: "string",
  enum: [...ANALYST_RANGES],
  description: "Período: today, yesterday, last_7_days, last_30_days, this_month, last_month, previous_7_days (la semana completa anterior a last_7_days)",
} as const;

export interface ToolEnv {
  source: AnalystSource;
  cache: TtlCache;
  cacheMs: number;
  /** Tope de caracteres de un resultado: lo que sobra se descarta para no gastar tokens. */
  maxChars?: number;
}

export interface Period {
  range: AnalystRange;
  bounds: Bounds;
  previous: Bounds;
  /** Momento de la consulta: un período en curso llega solo hasta acá. */
  now: Date;
}

export function periodOf(range: AnalystRange, now: Date): Period {
  if (range !== "previous_7_days") return { range, bounds: rangeBounds(range, now), previous: previousBounds(range, now), now };
  const weeksAgo = (n: number): Bounds => rangeBounds("last_7_days", new Date(now.getTime() - n * WEEK_MS));
  return { range, bounds: weeksAgo(1), previous: weeksAgo(2), now };
}

/** Días de Buenos Aires incluidos en el período: el `to` de los cálculos es exclusivo y el modelo lo leía como «incluye mañana». */
export const dayRange = (b: Bounds): { from: string; to: string } => ({
  from: localDateKey(b.from),
  to: localDateKey(new Date(new Date(b.to).getTime() - 1).toISOString()),
});

/** Tramo ya transcurrido: «este mes» termina hoy, no el último día del mes. */
const elapsed = ({ bounds, now }: Period): Bounds => ({ from: bounds.from, to: new Date(Math.min(new Date(bounds.to).getTime(), now.getTime())).toISOString() });

export const header = (p: Period) => ({ period: LABELS[p.range], key: p.range, ...dayRange(elapsed(p)), ...(p.now.getTime() < new Date(p.bounds.to).getTime() && { enCurso: true }) });

const MAX_CHARS = 7000;

export interface ToolSpec<S extends z.ZodType> {
  name: string;
  description: string;
  properties: Record<string, unknown>;
  required: string[];
  schema: S;
  run: (args: z.infer<S>) => Promise<unknown> | unknown;
}

/**
 * Herramienta del analista: argumentos validados, resultado de solo lectura, depurado de datos personales,
 * acotado en tamaño y con caché corta por (herramienta, argumentos).
 */
export function defineTool<S extends z.ZodType>(env: ToolEnv, spec: ToolSpec<S>): AgentTool {
  return {
    name: spec.name,
    description: spec.description,
    parameters: { type: "object", properties: spec.properties, required: spec.required, additionalProperties: false },
    validate: (raw) => spec.schema.parse(raw),
    run: async (args) => {
      const key = `${spec.name}:${JSON.stringify(args)}`;
      return env.cache.getOrLoad(key, env.cacheMs, async () => {
        const clean = sanitize(await spec.run(args as z.infer<S>));
        const text = JSON.stringify(clean);
        const max = env.maxChars ?? MAX_CHARS;
        return text.length <= max ? clean : { truncado: true, vista_previa: text.slice(0, max) };
      });
    },
  };
}

export const rangeOnly = z.object({ range: rangeSchema });
export const RANGE_ONLY_PROPS = { range: RANGE_PARAM };

export const pct = (current: number, previous: number): number | null =>
  previous > 0 ? Math.round(((current - previous) / previous) * 1000) / 10 : null;

export const round1 = (n: number): number => Math.round(n * 10) / 10;
