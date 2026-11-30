import { createAdminClient } from "@/utils/supabase/admin";
import { readConfig } from "@/lib/orders-server";
import { getGoogleReviews } from "./service";
import { PLACE_ID_KEY, type GoogleReviewsResult } from "./types";

/** Lee la clave (secreto del Worker) y el place_id (global_config) y devuelve las reseñas. Solo servidor. */
export async function loadGoogleReviews(): Promise<GoogleReviewsResult> {
  const apiKey = process.env.GOOGLE_PLACES_API_KEY;
  if (!apiKey?.trim()) return { status: "not_configured", missing: "key" };
  try {
    const config = await readConfig(createAdminClient());
    return await getGoogleReviews({ apiKey, placeId: config[PLACE_ID_KEY] });
  } catch (err) {
    console.error("[google-reviews]", err instanceof Error ? err.message : "lectura de configuración");
    return { status: "error", message: "No se pudieron leer las reseñas de Google." };
  }
}

/** Link de reseña del local (global_config.google_maps_url) con respaldo seguro. */
export async function readReviewLink(): Promise<string | null> {
  try {
    const url = (await readConfig(createAdminClient())).google_maps_url;
    return typeof url === "string" && /^https:\/\//i.test(url) ? url : null;
  } catch {
    return null;
  }
}
