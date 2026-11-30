import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { rateLimit, getClientIp } from "@/utils/rate-limit";
import { fudoGatewayConfig, GATEWAY_SIGNATURE_HEADER, verifyGatewaySignature } from "@/lib/fudo/gateway";
import { publishAfterCatalogSync } from "@/lib/gambeta/publish-server";

// Lo llama solo el Worker `fudo-gateway` cuando termina una sincronización del catálogo con cambios. Se prueba que
// viene del Worker con el mismo HMAC (FUDO_GATEWAY_SECRET) que usa el webhook de estados: no hace falta otro secreto.

const MAX_AGE_MS = 10 * 60_000;
const bodySchema = z.object({ event: z.literal("catalog-synced"), at: z.string().datetime() });

export async function POST(req: NextRequest) {
  if (!(await rateLimit(getClientIp(req), 30, 60_000))) return new NextResponse(null, { status: 429 });
  const cfg = fudoGatewayConfig();
  if (!cfg) return new NextResponse("Fudo not configured", { status: 503 });

  const rawBody = await req.text();
  if (!verifyGatewaySignature(rawBody, req.headers.get(GATEWAY_SIGNATURE_HEADER), cfg.secret)) {
    return NextResponse.json({ error: "Firma inválida." }, { status: 401 });
  }
  let json: unknown = null;
  try {
    json = JSON.parse(rawBody);
  } catch {
    // cuerpo no JSON: lo rechaza el esquema
  }
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) return NextResponse.json({ error: "Cuerpo inválido." }, { status: 400 });
  // Un aviso viejo repetido no dispara nada (el cuerpo firmado lleva la hora).
  if (Math.abs(Date.now() - Date.parse(parsed.data.at)) > MAX_AGE_MS) return NextResponse.json({ error: "Aviso vencido." }, { status: 400 });

  publishAfterCatalogSync();
  return NextResponse.json({ accepted: true }, { status: 202 });
}
