import { z } from "zod";

/** Claves de `global_config` que controlan los pedidos por WhatsApp (las lee el servidor en cada llamada). */
export const BOT_CONFIG_KEYS = [
  "bot_orders_enabled",
  "bot_orders_allowlist",
  "bot_max_units",
  "bot_max_total",
  "bot_max_active_orders",
  "bot_modo_entrenamiento",
] as const;

/** `["*"]` = todos; si no, lista de teléfonos solo con dígitos. Una lista vacía no se acepta: abriría el bot a todos sin decirlo. */
export const botOrdersAllowlistSchema = z.union([
  z.tuple([z.literal("*")]),
  z
    .array(z.string().regex(/^\d{6,20}$/, "Teléfono inválido: solo dígitos, con código de país."))
    .min(1, "Agregá al menos un teléfono.")
    .max(50),
]);

export const botConfigFields = {
  bot_orders_enabled: z.boolean().optional(),
  bot_orders_allowlist: botOrdersAllowlistSchema.optional(),
  bot_max_units: z.number().int().positive().max(1000).optional(),
  bot_max_total: z.number().finite().positive().max(100_000_000).optional(),
  bot_max_active_orders: z.number().int().positive().max(20).optional(),
  bot_modo_entrenamiento: z.boolean().optional(),
};

export interface BotOrdersSettings {
  enabled: boolean;
  /** "all" = todos; "list" = solo estos teléfonos. */
  who: "all" | "list";
  phones: string[];
  maxUnits: number;
  maxTotal: number;
  maxActive: number;
  trainingMode: boolean;
}

const num = (v: unknown, fallback: number): number => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : fallback);
const flag = (v: unknown): boolean => v === true || v === "true";

/** Lee los ajustes del bot desde `global_config` con los mismos valores por defecto que el servidor. */
export function readBotSettings(config: Record<string, unknown>): BotOrdersSettings {
  const raw = config.bot_orders_allowlist;
  const entries = Array.isArray(raw) ? raw.map(String) : typeof raw === "string" ? raw.split(/[,\s]+/).filter(Boolean) : [];
  const all = entries.length === 0 || entries.includes("*");
  return {
    enabled: flag(config.bot_orders_enabled),
    who: all ? "all" : "list",
    phones: all ? [] : entries.map((e) => e.replace(/\D/g, "")).filter(Boolean),
    maxUnits: num(config.bot_max_units, 12),
    maxTotal: num(config.bot_max_total, 80000),
    maxActive: num(config.bot_max_active_orders, 1),
    trainingMode: flag(config.bot_modo_entrenamiento),
  };
}
