const PLACE_ID_RE = /^[A-Za-z0-9_-]{10,200}$/;

/**
 * Link para que el cliente deje su reseña. Con Place ID válido abre directo el formulario de reseña de
 * Google; si no, el link de Maps cargado por el admin (solo https); si no hay nada, null (no se muestra el botón).
 */
export function reviewUrl(placeId: unknown, mapsUrl: unknown): string | null {
  const id = typeof placeId === "string" ? placeId.trim() : "";
  if (PLACE_ID_RE.test(id)) return `https://search.google.com/local/writereview?placeid=${encodeURIComponent(id)}`;
  const maps = typeof mapsUrl === "string" ? mapsUrl.trim() : "";
  return /^https:\/\//i.test(maps) ? maps : null;
}
