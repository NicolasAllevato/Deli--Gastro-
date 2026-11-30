/**
 * Reseñas de Google Maps del local. La fuente va detrás de `ReviewsSource` para poder cambiar de
 * Places API (New, máx. 5 reseñas) a Business Profile API («últimas 10») sin tocar el resto.
 *
 * Términos de Google: el texto de las reseñas NO se guarda en la base; solo se muestra lo que
 * devuelve la API (caché corta en memoria) con su atribución. Lo único persistido es el place_id.
 */

export const PLACE_ID_KEY = "google_place_id";

export interface GoogleReview {
  /** Nombre del autor (atribución obligatoria). */
  authorName: string;
  /** Link al perfil del autor en Google Maps (atribución obligatoria). */
  authorUrl: string | null;
  authorPhotoUrl: string | null;
  rating: number;
  text: string;
  /** «hace 2 semanas», tal cual lo manda Google. */
  relativeTime: string;
}

export interface GoogleReviewsData {
  placeId: string;
  placeName: string | null;
  /** Promedio que figura en Google (todas las reseñas). */
  rating: number | null;
  /** Cantidad total de reseñas en Google. */
  totalCount: number;
  /** Las que devuelve la API (máx. 5 con Places). */
  reviews: GoogleReview[];
  /** Promedio de `reviews` solamente (no se mezcla con `rating`). */
  recentAverage: number | null;
  /** Link «Reseñas de Google» al lugar. */
  mapsUrl: string | null;
}

export interface ReviewsSource {
  fetchReviews(placeId: string): Promise<GoogleReviewsData>;
}

/** Error de la fuente: el mensaje nunca incluye la clave. */
export class ReviewsSourceError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "ReviewsSourceError";
    this.status = status;
  }
}

export type GoogleReviewsResult =
  | { status: "ok"; data: GoogleReviewsData }
  | { status: "not_configured"; missing: "key" | "place_id" }
  | { status: "error"; message: string };
