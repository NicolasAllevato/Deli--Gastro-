import { describeSchedule, parseOpenDays, OPEN_DAYS_KEY } from "../agent/hours.ts";
import { localAddressFrom } from "../fulfillment.ts";
import { normalizeInstagram } from "../instagram.ts";
import { DEFAULT_BRAND, type EmailBrand } from "./template.ts";

const str = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/**
 * Firma de los mails desde `global_config` («Datos del local»): dirección, teléfono, Instagram y
 * horario. El nombre de marca es siempre «La Gambeta» (no el de la app).
 */
export function brandFromConfig(config: Record<string, unknown> | null | undefined): EmailBrand {
  const cfg = config ?? {};
  const open = str(cfg.horario_apertura);
  const close = str(cfg.horario_cierre);
  return {
    ...DEFAULT_BRAND,
    address: localAddressFrom(cfg),
    phone: str(cfg.local_telefono) || undefined,
    instagram: normalizeInstagram(cfg.local_instagram) ?? undefined,
    hours: open && close ? describeSchedule({ open, close, days: parseOpenDays(cfg[OPEN_DAYS_KEY]) }) : undefined,
  };
}
