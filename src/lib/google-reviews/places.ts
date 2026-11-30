import { ReviewsSourceError, type GoogleReview, type GoogleReviewsData, type ReviewsSource } from "./types.ts";

const PLACES_BASE = "https://places.googleapis.com/v1/places/";
/** Solo estos campos: define qué SKU se factura y evita traer de más. */
export const PLACES_FIELD_MASK = "id,displayName,rating,userRatingCount,reviews,googleMapsUri";
const TIMEOUT_MS = 5_000;
const MAX_REVIEWS = 5;
const PLACE_ID_RE = /^[A-Za-z0-9_-]{10,200}$/;

export const isValidPlaceId = (value: string): boolean => PLACE_ID_RE.test(value);

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
/** Solo https: nada de javascript: ni data: en href/src. */
const httpsUrl = (v: unknown): string | null => {
  const s = str(v);
  return s && /^https:\/\//i.test(s) ? s : null;
};

function parseReview(raw: unknown): GoogleReview | null {
  const r = obj(raw);
  const rating = num(r.rating);
  if (rating === null) return null;
  const author = obj(r.authorAttribution);
  const text = str(obj(r.text).text) ?? str(obj(r.originalText).text) ?? "";
  return {
    authorName: str(author.displayName) ?? "Usuario de Google",
    authorUrl: httpsUrl(author.uri),
    authorPhotoUrl: httpsUrl(author.photoUri),
    rating,
    text,
    relativeTime: str(r.relativePublishTimeDescription) ?? "",
  };
}

/** Respuesta de Place Details (New) → datos del dominio. Puro, para testear sin red. */
export function parsePlaceDetails(placeId: string, body: unknown): GoogleReviewsData {
  const p = obj(body);
  const reviews = (Array.isArray(p.reviews) ? p.reviews : [])
    .map(parseReview)
    .filter((r): r is GoogleReview => r !== null)
    .slice(0, MAX_REVIEWS);
  const recentAverage = reviews.length
    ? Math.round((reviews.reduce((sum, r) => sum + r.rating, 0) / reviews.length) * 10) / 10
    : null;
  return {
    placeId,
    placeName: str(obj(p.displayName).text),
    rating: num(p.rating),
    totalCount: Math.max(0, Math.trunc(num(p.userRatingCount) ?? 0)),
    reviews,
    recentAverage,
    mapsUrl: httpsUrl(p.googleMapsUri),
  };
}

export interface PlacesSourceOptions {
  apiKey: string;
  fetchImpl?: typeof fetch;
}

/** Fuente real: Places API (New) → Place Details. La clave viaja solo en el header, del lado servidor. */
export function createPlacesSource({ apiKey, fetchImpl = fetch }: PlacesSourceOptions): ReviewsSource {
  return {
    async fetchReviews(placeId) {
      if (!isValidPlaceId(placeId)) throw new ReviewsSourceError("place_id inválido");
      let res: Response;
      try {
        res = await fetchImpl(`${PLACES_BASE}${encodeURIComponent(placeId)}?languageCode=es`, {
          method: "GET",
          headers: { "X-Goog-Api-Key": apiKey, "X-Goog-FieldMask": PLACES_FIELD_MASK },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch {
        // Sin detalle del error original: podría traer la URL o los headers.
        throw new ReviewsSourceError("No se pudo conectar con Google.");
      }
      if (!res.ok) throw new ReviewsSourceError(`Google respondió ${res.status}.`, res.status);
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        throw new ReviewsSourceError("Respuesta de Google ilegible.");
      }
      return parsePlaceDetails(placeId, body);
    },
  };
}
