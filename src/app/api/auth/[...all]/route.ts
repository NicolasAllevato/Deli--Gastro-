import { NextResponse } from "next/server";
import { usesD1, getAuth } from "@/lib/data";
import { sendResetPassword, sendVerificationEmail } from "@/lib/email/auth-mail";

/**
 * Better Auth (etapa 3 del corte). Solo existe: con Supabase responde 404
 * para que nadie pueda crear sesiones paralelas. /api/auth/courier-pin es una ruta propia y
 * tiene prioridad sobre este catch-all.
 *
 * El alta pública NO pasa por acá: Better Auth la acepta (allowSignUp) solo para la ruta propia
 * /api/client/registro, que valida los datos, crea la ficha del cliente y exige captcha.
 */
const SIGN_UP_PATH = /\/sign-up\/[^/]+\/?$/;

async function handle(req: Request): Promise<Response> {
  if (!usesD1()) return NextResponse.json({ error: "No encontrado" }, { status: 404 });
  if (SIGN_UP_PATH.test(new URL(req.url).pathname)) {
    return NextResponse.json({ error: "No encontrado" }, { status: 404 });
  }
  const auth = await getAuth(sendResetPassword, sendVerificationEmail);
  return auth.handler(req);
}

export const GET = handle;
export const POST = handle;
