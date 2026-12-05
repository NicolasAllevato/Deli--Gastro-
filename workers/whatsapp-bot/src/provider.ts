import { parseWhatsAppProvider, WHATSAPP_PROVIDER_KEY, type WhatsAppProvider } from "../../../src/lib/whatsapp/provider.ts";
import { createOpenWAClient, openwaConfigFromEnv, type OpenWAConfig } from "../../../src/lib/whatsapp/openwa.ts";
import type { SqlDatabase } from "../../../src/lib/data/sql.ts";

/** Secrets de OpenWA (solo nombres en wrangler.toml; los valores se cargan con `wrangler secret put`). */
export interface OpenWAEnv {
  OPENWA_URL?: string;
  OPENWA_API_KEY?: string;
  OPENWA_SESSION_ID?: string;
  OPENWA_WEBHOOK_SECRET?: string;
}

/** Proveedor elegido en el panel (`global_config.whatsapp_proveedor`). Ante cualquier falla, "meta". */
export async function loadProvider(db: SqlDatabase): Promise<WhatsAppProvider> {
  try {
    const row = await db.prepare("SELECT value FROM global_config WHERE key = ?").bind(WHATSAPP_PROVIDER_KEY).first<{ value: string }>();
    return row ? parseWhatsAppProvider(JSON.parse(row.value)) : "meta";
  } catch {
    return "meta";
  }
}

export interface OpenWAChannel {
  cfg: OpenWAConfig;
  send: (phone: string, text: string) => Promise<string>;
}

/** Canal de salida por OpenWA; null si falta algún dato (el bot no responde y el turno se reintenta). */
export function openwaChannel(env: OpenWAEnv, fetchImpl: typeof fetch = fetch): OpenWAChannel | null {
  const cfg = openwaConfigFromEnv({ ...env });
  if (!cfg) return null;
  const client = createOpenWAClient(cfg, fetchImpl);
  return { cfg, send: (phone, text) => client.sendText(phone, text) };
}
