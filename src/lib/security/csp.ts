import { SITE_PHOTO_HOST } from "../gambeta/photos.ts";

export interface CspOptions {
  /** Nonce del request (páginas HTML). Sin nonce se arma la CSP estática de /api y la carta PDF. */
  nonce?: string | null;
  isDev?: boolean;
  /** Host público del bucket R2 de imágenes de productos, si está configurado. */
  r2Host?: string | null;
  /** Solo la carta en PDF: el editor de /admin/carta la muestra en un iframe del mismo origen. */
  embebible?: boolean;
}

/** Prefetch de next/link. Solo sirve para saltear el nonce: lo controla el cliente, no es una señal de confianza. */
export function isPrefetchRequest(headers: Headers): boolean {
  return headers.has("next-router-prefetch") || headers.get("purpose") === "prefetch";
}

/** Nonce nuevo e impredecible por request (base64 de un UUID aleatorio). */
export function generateNonce(): string {
  return btoa(crypto.randomUUID());
}

/**
 * Content-Security-Policy.
 * - script-src: con nonce, `'self' 'nonce-X' 'strict-dynamic'` y SIN 'unsafe-inline'. 'strict-dynamic' deja que los
 *   scripts con nonce carguen otros (los chunks de Next, el SDK de Facebook que inyecta EmbeddedSignup); en los
 *   navegadores que lo soportan se ignoran 'self' y los hosts de la lista, que quedan como respaldo.
 * - style-src conserva 'unsafe-inline' a propósito: React/Next y Leaflet usan atributos `style` y estilos inline que
 *   no admiten nonce, y el riesgo de inyección vía CSS es muy menor que el de scripts.
 */
export function buildCsp({ nonce = null, isDev = false, r2Host = null, embebible = false }: CspOptions = {}): string {
  const scriptSrc = nonce
    ? `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""} https://challenges.cloudflare.com https://connect.facebook.net`
    : `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""} https://connect.facebook.net https://challenges.cloudflare.com`;
  return [
    "default-src 'self'",
    scriptSrc,
    "frame-src 'self' https://*.facebook.com https://challenges.cloudflare.com",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: https://picsum.photos https://lh3.googleusercontent.com https://*.tile.openstreetmap.org${r2Host ? ` https://${r2Host}` : ""} https://${SITE_PHOTO_HOST}`,
    "font-src 'self'",
    "connect-src 'self' https://*.facebook.com https://graph.facebook.com",
    embebible ? "frame-ancestors 'self'" : "frame-ancestors 'none'",
    "form-action 'self'",
    "base-uri 'self'",
  ].join("; ");
}
