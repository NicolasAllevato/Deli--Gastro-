import { NextRequest, NextResponse } from "next/server";
import { guardAdmin } from "@/lib/auth/adminGuard";
import { createAdminClient } from "@/utils/db/admin";
import { readConfig } from "@/lib/orders-server";
import { localAddressFrom } from "@/lib/fulfillment";
import { PlaceSearchError, searchPlaceCandidates } from "@/lib/google-reviews/find-place";

const BUSINESS_NAME = "La Gambeta Pizzería";
const NO_KEY_MESSAGE = "Falta la clave de Google Places; cargá el Place ID a mano.";
const FINDER_URL = "https://developers.google.com/maps/documentation/places/web-service/place-id";

/** Busca el Place ID del local por nombre y dirección. Devuelve hasta 3 candidatos; nunca la clave. */
export async function POST(req: NextRequest) {
  const denied = await guardAdmin(req, 10);
  if (denied) return denied;
  const apiKey = process.env.GOOGLE_PLACES_API_KEY;
  if (!apiKey?.trim()) {
    return NextResponse.json({ error: NO_KEY_MESSAGE, finderUrl: FINDER_URL }, { status: 503 });
  }
  try {
    const config = await readConfig(createAdminClient());
    const query = `${BUSINESS_NAME}, ${localAddressFrom(config)}`;
    const candidates = await searchPlaceCandidates({ apiKey, query });
    return NextResponse.json({ candidates }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    const message = err instanceof PlaceSearchError ? err.message : "No se pudo buscar el local.";
    return NextResponse.json({ error: message, finderUrl: FINDER_URL }, { status: 502 });
  }
}
