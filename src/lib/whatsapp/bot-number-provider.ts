import type { WhatsAppProvider } from "./provider.ts";

export interface BotNumberSources {
  provider(): Promise<WhatsAppProvider>;
  meta(): Promise<string | null>;
  /** Número de la sesión OpenWA conectada; null si no hay sesión conectada o falta la configuración. */
  openwa(): Promise<string | null>;
}

/** Número del bot según el proveedor activo. Con OpenWA desconectado devuelve null: mejor sin enlace que uno que no responde. */
export async function resolveBotNumber(sources: BotNumberSources): Promise<string | null> {
  return (await sources.provider()) === "openwa" ? sources.openwa() : sources.meta();
}
