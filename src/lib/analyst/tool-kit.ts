import { z } from "zod";
import type { AgentTool } from "../agent/loop.ts";
import { RANGE_KEYS, RANGE_LABELS, localDateKey, previousBounds, rangeBounds, type Bounds, type RangeKey } from "../reports/range.ts";
import { TtlCache } from "./cache.ts";
import { sanitize } from "./pii.ts";
import type { AnalystSource } from "./types.ts";

export const rangeSchema = z.enum(RANGE_KEYS as [RangeKey, ...RangeKey[]]);
export const RANGE_PARAM = {
  type: "string",
  enum: [...RANGE_KEYS],
  description: "Período: today, yesterday, last_7_days, last_30_days, this_month, last_month",
} as const;

export interface ToolEnv {
  source: AnalystSource;
  cache: TtlCache;
  cacheMs: number;
  /** Tope de caracteres de un resultado: lo que sobra se descarta para no gastar tokens. */
  maxChars?: number;
}

export interface Period {
  range: RangeKey;
  bounds: Bounds;
  previous: Bounds;
}

export const periodOf = (range: RangeKey, now: Date): Period => ({
  range,
  bounds: rangeBounds(range, now),
  previous: previousBounds(range, now),
});

/** Días de Buenos Aires incluidos en el período: el `to` de los cálculos es exclusivo y el modelo lo leía como «incluye mañana». */
export const dayRange = (b: Bounds): { from: string; to: string } => ({
  from: localDateKey(b.from),
  to: localDateKey(new Date(new Date(b.to).getTime() - 1).toISOString()),
});

export const header = (p: Period) => ({ period: RANGE_LABELS[p.range], key: p.range, ...dayRange(p.bounds) });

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
