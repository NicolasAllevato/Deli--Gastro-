import { createAdminClient } from "@/utils/db/admin";
import { createCachedNumberReader } from "../cached-number-reader";
import { clientFor, loadWhatsAppSettings } from "./config";

/**
 * Número conectado del bot en vivo (`display_phone_number`); null si no hay bot conectado. Lanza si Meta o la base fallan.
 * Solo lee el número de Meta: con OpenWA no hay enlace a WhatsApp.
 */
export async function readBotWhatsappNumber(): Promise<string | null> {
  const wa = clientFor(await loadWhatsAppSettings(createAdminClient()));
  return wa ? (await wa.getPhoneInfo()).display_phone_number ?? null : null;
}

/** Para el chat del portal (cada mensaje): caché en memoria y tope de 3 s, para no esperar a Meta en cada respuesta. */
export const readBotWhatsappNumberCached = createCachedNumberReader({
  read: readBotWhatsappNumber,
  onError: (error) => console.error("[chat] no se pudo leer el número del bot:", error instanceof Error ? error.message : "error desconocido"),
});
