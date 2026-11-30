import { createPlacesSource, isValidPlaceId } from "./places.ts";
import { ReviewsSourceError, type GoogleReviewsData, type GoogleReviewsResult, type ReviewsSource } from "./types.ts";

/** Caché corta para limitar el costo de la API (los términos de Google solo permiten cachear poco tiempo). */
export const REVIEWS_TTL_MS = 60 * 60 * 1000;

interface CacheEntry {
  at: number;
  data: GoogleReviewsData;
}
const cache = new Map<string, CacheEntry>();

export function clearGoogleReviewsCache(): void {
  cache.clear();
}

export interface GoogleReviewsDeps {
  /** Valor de GOOGLE_PLACES_API_KEY. */
  apiKey: string | null | undefined;
  /** Valor de global_config.google_place_id. */
  placeId: unknown;
  /** Para cambiar de fuente (Business Profile API) o testear. */
  source?: ReviewsSource;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/** Orquesta config + caché + fuente. Nunca lanza y nunca incluye la clave en el mensaje. */
export async function getGoogleReviews(deps: GoogleReviewsDeps): Promise<GoogleReviewsResult> {
  const apiKey = deps.apiKey?.trim();
  if (!apiKey) return { status: "not_configured", missing: "key" };
  const placeId = typeof deps.placeId === "string" ? deps.placeId.trim() : "";
  if (!placeId || !isValidPlaceId(placeId)) return { status: "not_configured", missing: "place_id" };

  const now = (deps.now ?? Date.now)();
  const hit = cache.get(placeId);
  if (hit && now - hit.at < REVIEWS_TTL_MS) return { status: "ok", data: hit.data };

  const source = deps.source ?? createPlacesSource({ apiKey, fetchImpl: deps.fetchImpl });
  try {
    const data = await source.fetchReviews(placeId);
    cache.set(placeId, { at: now, data });
    return { status: "ok", data };
  } catch (err) {
    const message = err instanceof ReviewsSourceError ? err.message : "No se pudieron leer las reseñas de Google.";
    return { status: "error", message: message.split(apiKey).join("[clave]") };
  }
}
