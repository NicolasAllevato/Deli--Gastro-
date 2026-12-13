import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/utils/db/admin";
import { rateLimit, getClientIp } from "@/utils/rate-limit";
import { requireClient } from "@/lib/auth/requireClient";
import { isAuthorizationError } from "@/lib/auth/requireRole";
import { isDemoMode } from "@/lib/demo/mode";
import { geocodeAddress } from "@/lib/geocode";
import { readConfig } from "@/lib/orders-server";
import { SAMPLE_ADDRESSES } from "@/lib/restaurant";
import { resolveAddressSearch } from "@/lib/client-address";
import { signGeocoded } from "@/lib/place-proof";
import { localFromConfig } from "@/lib/zones-server";

const querySchema = z.string().trim().min(5, "Escribí la calle y la altura").max(200);

/**
 * Busca una dirección y devuelve hasta 5 coordenadas candidatas.
 * Con `match=1` responde `{ match, candidates }`: `match` es el resultado único y confiable (cerca del local y con la
 * altura pedida) o `null`, y los candidatos son los que están en el área de entrega. Cada punto lleva su `proof`: la firma que
 * el servidor exige después (ver `place-proof`).
 */
export async function GET(req: NextRequest) {
  if (!(await rateLimit(getClientIp(req), 20, 60_000))) {
    return NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 });
  }

  const auth = await requireClient(req);
  if (isAuthorizationError(auth)) return auth.error;

  const query = querySchema.safeParse(req.nextUrl.searchParams.get("q") ?? "");
  if (!query.success) {
    return NextResponse.json({ error: query.error.issues[0]?.message ?? "Dirección inválida." }, { status: 400 });
  }

  const wantsMatch = req.nextUrl.searchParams.get("match") === "1";

  // El modo demo no sale a internet: busca entre las direcciones de ejemplo.
  if (isDemoMode()) {
    const needle = query.data.toLowerCase();
    const matches = SAMPLE_ADDRESSES.filter((a) =>
      `${a.label} ${a.address}`.toLowerCase().includes(needle),
    ).map((a) => ({ label: a.address, lat: a.lat, lng: a.lng }));
    return NextResponse.json(wantsMatch ? { match: null, candidates: matches } : matches);
  }

  try {
    const local = localFromConfig(await readConfig(createAdminClient()));
    const results = await geocodeAddress(query.data, local);
    if (!wantsMatch) return NextResponse.json(results);
    const found = resolveAddressSearch(query.data, results, local);
    const signed = <T extends { lat: number; lng: number }>(p: T) => ({ ...p, proof: signGeocoded(query.data, p) });
    return NextResponse.json({ match: found.match && signed(found.match), candidates: found.candidates.map(signed) });
  } catch {
    return NextResponse.json({ error: "No pudimos buscar la dirección. Probá de nuevo en un momento." }, { status: 502 });
  }
}
