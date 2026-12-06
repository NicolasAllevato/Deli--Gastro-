import { whatsappDigits } from "./gambeta/business.ts";

export const CHAT_UNAVAILABLE_TEXT =
  "El chat todavía no está disponible. Escribinos por WhatsApp y te respondemos al toque.";

/**
 * Enlace `https://wa.me/<número>` a partir del teléfono de «Datos del local» (`local_telefono`).
 * Devuelve null si no hay teléfono o no se puede normalizar a un celular argentino (nunca un enlace roto).
 */
export function whatsappUrlFromConfig(config: Record<string, unknown>): string | null {
  const raw = typeof config.local_telefono === "string" ? config.local_telefono : "";
  const digits = raw.replace(/\D/g, "").replace(/^0+/, "");
  const withCountry = /^\d{10}$/.test(digits) ? `54${digits}` : digits;
  const normalized = whatsappDigits(withCountry);
  return normalized ? `https://wa.me/${normalized}` : null;
}

/** Respuesta del chat cuando no hay asistente conectado: texto neutro y, si hay número, el enlace a WhatsApp. */
export function chatUnavailableReply(config: Record<string, unknown>): { reply: string; whatsappUrl: string | null } {
  return { reply: CHAT_UNAVAILABLE_TEXT, whatsappUrl: whatsappUrlFromConfig(config) };
}
