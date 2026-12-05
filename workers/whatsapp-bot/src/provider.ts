import { parseWhatsAppProvider, WHATSAPP_PROVIDER_KEY, type WhatsAppProvider } from "../../../src/lib/whatsapp/provider.ts";
import { createOpenWAClient, openwaConfigFromEnv, type OpenWAConfig } from "../../../src/lib/whatsapp/openwa.ts";
import { safeError } from "./privacy.ts";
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

/** Canal de salida del bot: `wa` solo existe con Meta (audios, documentos y fotos); con OpenWA es solo texto. */
export interface OutboundChannel<W> {
  provider: WhatsAppProvider;
  wa?: W;
  sendText: (phone: string, text: string) => Promise<string>;
}

export interface ChannelDeps<W> {
  provider: WhatsAppProvider;
  /** Canal de OpenWA o null si faltan secrets. */
  openwa: OpenWAChannel | null;
  /** Cliente de Meta o null si falta el token. */
  meta: () => Promise<{ wa: W; sendText: (phone: string, text: string) => Promise<string> } | null>;
  log: (message: string, detail?: unknown) => void;
}

/**
 * Elige por dónde responde el bot. Con "openwa" y secrets incompletos NO queda mudo: avisa en el log y
 * cae a Meta (el comportamiento oficial). Con "meta" no mira OpenWA.
 */
export async function resolveChannel<W>(deps: ChannelDeps<W>): Promise<OutboundChannel<W> | null> {
  if (deps.provider === "openwa") {
    if (deps.openwa) return { provider: "openwa", sendText: deps.openwa.send };
    deps.log("[whatsapp-bot] proveedor openwa sin configuración completa: se usa Meta", safeError(new Error("OPENWA_* incompleto o sin https")));
  }
  const meta = await deps.meta();
  return meta ? { provider: "meta", wa: meta.wa, sendText: meta.sendText } : null;
}
