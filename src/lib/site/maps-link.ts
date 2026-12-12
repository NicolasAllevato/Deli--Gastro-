/** Enlace a Google Maps del local: el configurado si es https de Google Maps; si no, una búsqueda por dirección. */
export function mapsHref(address: string, configured?: unknown): string {
  const url = typeof configured === "string" ? configured.trim() : "";
  if (isGoogleMapsUrl(url)) return url;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`La Gambeta, ${address}`)}`;
}

function isGoogleMapsUrl(value: string): boolean {
  try {
    const u = new URL(value);
    if (u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase();
    if (host === "maps.app.goo.gl" || host === "maps.google.com") return true;
    return /^(www\.)?google\.com(\.ar)?$/.test(host) && u.pathname.startsWith("/maps");
  } catch {
    return false;
  }
}
