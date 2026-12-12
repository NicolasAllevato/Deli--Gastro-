/**
 * Instagram como lo espera el sitio: «@usuario» (el link se arma con `instagram.replace('@','')`).
 * Acepta «usuario», «@usuario» o una URL de instagram.com; devuelve null si no hay un usuario válido.
 */
export function normalizeInstagram(value: unknown): string | null {
  let raw = typeof value === "string" ? value.trim() : "";
  const url = /^(?:https?:\/\/)?(?:www\.)?instagram\.com\/([^/?#\s]+)/i.exec(raw);
  if (url) raw = url[1];
  const handle = raw.replace(/^@/, "");
  return /^[A-Za-z0-9._]{1,30}$/.test(handle) ? `@${handle}` : null;
}

/** Usuario sin «@», o "" si el valor no es válido. */
export function instagramHandle(value: unknown): string {
  return normalizeInstagram(value)?.slice(1) ?? "";
}
