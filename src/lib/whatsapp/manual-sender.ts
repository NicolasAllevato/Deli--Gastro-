import type { OpenWAConfig } from "./openwa.ts";
import type { WhatsAppProvider } from "./provider.ts";

export const OPENWA_NOT_CONFIGURED = "OpenWA no está configurado";
export const OPENWA_SEND_FAILED = "No se pudo enviar por OpenWA.";

export type ManualSenderChoice<M> =
  | { ok: true; via: "openwa"; config: OpenWAConfig }
  | { ok: true; via: "meta"; client: M }
  | { ok: false; status: 400; error: string };

/**
 * Por dónde sale una respuesta manual de Conversaciones. Con "openwa" y sin configuración responde 400:
 * nunca cae a Meta en silencio (el local creería que escribió por el número de pruebas).
 */
export function chooseManualSender<M>(provider: WhatsAppProvider, openwa: OpenWAConfig | null, meta: M | null): ManualSenderChoice<M> {
  if (provider === "openwa") {
    return openwa ? { ok: true, via: "openwa", config: openwa } : { ok: false, status: 400, error: OPENWA_NOT_CONFIGURED };
  }
  return meta ? { ok: true, via: "meta", client: meta } : { ok: false, status: 400, error: "Conectá WhatsApp primero." };
}
