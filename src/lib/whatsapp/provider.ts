/** Proveedor de WhatsApp: Meta (oficial) o OpenWA (QR, no oficial, solo pruebas). */
export const WHATSAPP_PROVIDERS = ["meta", "openwa"] as const;
export type WhatsAppProvider = (typeof WHATSAPP_PROVIDERS)[number];

/** Clave de `global_config` (solo la edita el dueño, en Admin → WhatsApp). */
export const WHATSAPP_PROVIDER_KEY = "whatsapp_proveedor";

/** Cualquier valor ausente o desconocido es "meta": ante la duda el comportamiento es el oficial. */
export function parseWhatsAppProvider(value: unknown): WhatsAppProvider {
  return typeof value === "string" && value.trim().toLowerCase() === "openwa" ? "openwa" : "meta";
}
