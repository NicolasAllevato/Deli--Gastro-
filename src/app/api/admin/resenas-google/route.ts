import { NextRequest, NextResponse } from "next/server";
import { guardAdmin } from "@/lib/auth/adminGuard";
import { loadGoogleReviews } from "@/lib/google-reviews/server";

/** Reseñas de Google para el panel: incluye el estado «falta conectar» para mostrar la ayuda. */
export async function GET(req: NextRequest) {
  const denied = await guardAdmin(req, 30);
  if (denied) return denied;
  return NextResponse.json(await loadGoogleReviews(), { headers: { "Cache-Control": "no-store" } });
}
