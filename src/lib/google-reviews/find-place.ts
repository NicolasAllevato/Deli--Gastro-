const SEARCH_URL = "https://places.googleapis.com/v1/places:searchText";
/** Solo id, nombre y dirección: SKU más barato y nada de más. */
export const SEARCH_FIELD_MASK = "places.id,places.displayName,places.formattedAddress";
const TIMEOUT_MS = 5_000;
const MAX_CANDIDATES = 3;

export interface PlaceCandidate {
  placeId: string;
  name: string;
  address: string;
}

export class PlaceSearchError extends Error {}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** Text Search (Places API New) → hasta 3 candidatos. La clave viaja solo en el header. */
export async function searchPlaceCandidates(
  { apiKey, query, fetchImpl = fetch }: { apiKey: string; query: string; fetchImpl?: typeof fetch },
): Promise<PlaceCandidate[]> {
  let res: Response;
  try {
    res = await fetchImpl(SEARCH_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Goog-Api-Key": apiKey, "X-Goog-FieldMask": SEARCH_FIELD_MASK },
      body: JSON.stringify({ textQuery: query, languageCode: "es", pageSize: MAX_CANDIDATES }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new PlaceSearchError("No se pudo conectar con Google.");
  }
  if (!res.ok) throw new PlaceSearchError(`Google respondió ${res.status}.`);
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new PlaceSearchError("Respuesta de Google ilegible.");
  }
  const places = obj(body).places;
  return (Array.isArray(places) ? places : [])
    .map((p): PlaceCandidate => ({
      placeId: str(obj(p).id),
      name: str(obj(obj(p).displayName).text),
      address: str(obj(p).formattedAddress),
    }))
    .filter((c) => c.placeId)
    .slice(0, MAX_CANDIDATES);
}
