import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { rateLimit, getClientIp } from "@/utils/rate-limit";
import { publishBusinessChange } from "@/lib/gambeta/publish-server";
import { requireRole, isAuthorizationError } from "@/lib/auth/requireRole";
import { clearMpCredentials, mpStatus, saveMpCredentials, testMpConnection, validateMpInput } from "@/lib/payments/mp-settings";

const putSchema = z
  .object({ accessToken: z.string().max(400).optional(), webhookSecret: z.string().max(400).optional() })
  .strict();

async function guard(req: NextRequest, limit: number) {
  if (!(await rateLimit(getClientIp(req), limit, 60_000))) {
    return NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 });
  }
  const auth = await requireRole("admin", req);
  return isAuthorizationError(auth) ? auth.error : null;
}

function saveFailure(error: unknown) {
  const missingKey = error instanceof Error && /SETTINGS_ENC_KEY/.test(error.message);
  console.error("[mp.admin] no se pudo guardar:", missingKey ? "falta o es inválida SETTINGS_ENC_KEY" : "error de base");
  return NextResponse.json(
    { error: missingKey ? "El servidor no tiene configurada la clave de cifrado (SETTINGS_ENC_KEY)." : "No se pudo guardar." },
    { status: 500 },
  );
}

/** Los secretos nunca salen: solo una pista con los últimos caracteres. */
export async function GET(req: NextRequest) {
  const denied = await guard(req, 60);
  if (denied) return denied;
  return NextResponse.json(await mpStatus());
}

export async function PUT(req: NextRequest) {
  const denied = await guard(req, 20);
  if (denied) return denied;
  const parsed = putSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Body inválido." }, { status: 400 });
  const invalid = validateMpInput(parsed.data);
  if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });
  try {
    await saveMpCredentials(parsed.data);
  } catch (error: unknown) {
    return saveFailure(error);
  }
  publishBusinessChange();
  return NextResponse.json(await mpStatus());
}

export async function DELETE(req: NextRequest) {
  const denied = await guard(req, 20);
  if (denied) return denied;
  try {
    await clearMpCredentials();
  } catch (error: unknown) {
    return saveFailure(error);
  }
  publishBusinessChange();
  return NextResponse.json(await mpStatus());
}

export async function POST(req: NextRequest) {
  const denied = await guard(req, 10);
  if (denied) return denied;
  return NextResponse.json(await testMpConnection());
}
