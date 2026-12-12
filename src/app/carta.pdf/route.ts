import type { NextRequest } from "next/server";
import { cartaPdfResponse } from "@/lib/carta-pdf/handler";
import { redirigirCartaPdf } from "@/lib/carta-pdf/redirect";

/** Los QR ya impresos apuntan acá: llevan a la carta web. `?descargar=1` sigue dando el PDF. */
export async function GET(req: NextRequest) {
  return redirigirCartaPdf(req.nextUrl.searchParams) ?? cartaPdfResponse(req);
}
