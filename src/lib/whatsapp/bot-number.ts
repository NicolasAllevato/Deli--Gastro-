import { createAdminClient } from "@/utils/db/admin";
import { createCachedNumberReader } from "../cached-number-reader";
import { resolveBotNumber } from "./bot-number-provider";
import { clientFor, loadWhatsAppSettings } from "./config";
import { createOpenWAAdmin } from "./openwa-admin";
import { openwaConfigFromEnv } from "./openwa";
import { WHATSAPP_PROVIDER_KEY, parseWhatsAppProvider } from "./provider";

/**
 * Número conectado del bot en Meta (`display_phone_number`); null si no hay bot conectado. Lanza si Meta o la base fallan.
 * Lo usa la publicación al sitio, que siempre es el número de Meta.
 */
export async function readBotWhatsappNumber(): Promise<string | null> {
  const wa = clientFor(await loadWhatsAppSettings(createAdminClient()));
  return wa ? (await wa.getPhoneInfo()).display_phone_number ?? null : null;
}

/** Número del bot según el proveedor activo (Meta u OpenWA). Lanza si Meta, OpenWA o la base fallan. */
export function readActiveBotWhatsappNumber(): Promise<string | null> {
  return resolveBotNumber({
    provider: async () => {
      const { data } = await createAdminClient().from("global_config").select("value").eq("key", WHATSAPP_PROVIDER_KEY).maybeSingle();
      return parseWhatsAppProvider(data?.value);
    },
    meta: readBotWhatsappNumber,
    openwa: async () => {
      const cfg = openwaConfigFromEnv();
      return cfg ? createOpenWAAdmin(cfg).connectedPhone() : null;
    },
  });
}

/** Para el chat del portal (cada mensaje): caché en memoria y tope de 3 s, para no esperar al proveedor en cada respuesta. */
export const readBotWhatsappNumberCached = createCachedNumberReader({
  read: readActiveBotWhatsappNumber,
  onError: (error) => console.error("[chat] no se pudo leer el número del bot:", error instanceof Error ? error.message : "error desconocido"),
});
