import { createAdminClient } from "@/utils/db/admin";
import { clientFor, loadWhatsAppSettings } from "./config";

/** Número conectado del bot en vivo (`display_phone_number`); null si no hay bot conectado. Lanza si Meta o la base fallan. */
export async function readBotWhatsappNumber(): Promise<string | null> {
  const wa = clientFor(await loadWhatsAppSettings(createAdminClient()));
  return wa ? (await wa.getPhoneInfo()).display_phone_number ?? null : null;
}
