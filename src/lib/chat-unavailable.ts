import { whatsappDigits } from "./gambeta/business.ts";

export const CHAT_UNAVAILABLE_TEXT =
  "El chat todavía no está disponible. Escribinos por WhatsApp y te respondemos al toque.";

/**
 * Enlace `https://wa.me/<número>` a partir del número conectado del bot (`display_phone_number`).
 * Devuelve null si no hay número o no es un celular argentino válido (nunca un enlace roto).
 */
export function whatsappUrlFromBotNumber(botNumber: string | null | undefined): string | null {
  const normalized = whatsappDigits(botNumber);
  return normalized ? `https://wa.me/${normalized}` : null;
}

/** Respuesta del chat cuando no hay asistente conectado: texto neutro y, si hay número del bot, el enlace a WhatsApp. */
export function chatUnavailableReply(botNumber: string | null | undefined): { reply: string; whatsappUrl: string | null } {
  return { reply: CHAT_UNAVAILABLE_TEXT, whatsappUrl: whatsappUrlFromBotNumber(botNumber) };
}
