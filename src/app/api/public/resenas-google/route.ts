import { NextRequest, NextResponse } from "next/server";
import { rateLimit, getClientIp } from "@/utils/rate-limit";
import { loadGoogleReviews } from "@/lib/google-reviews/server";

/** Reseñas de Google para el portal. Sin conexión o con error no devuelve datos (el portal no muestra nada). */
export async function GET(req: NextRequest) {
  if (!(await rateLimit(`resenas-google:${getClientIp(req)}`, 30, 60_000))) {
    return NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 });
  }
  const result = await loadGoogleReviews();
  return NextResponse.json(
    { data: result.status === "ok" ? result.data : null },
    { headers: { "Cache-Control": "public, max-age=300" } },
  );
}
