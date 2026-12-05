import { NextResponse } from "next/server";
import { usesD1, getAuth } from "@/lib/data";
import { resolveEmailSender } from "@/lib/daily-summary/email";
import { getEmailBinding } from "@/lib/daily-summary/email-binding";
import { buildResetEmail } from "@/lib/auth/reset-email";
import { buildVerifyEmail } from "@/lib/auth/verify-email";
import { loadBrand } from "@/lib/email/brand-server";

/**
 * Better Auth (etapa 3 del corte). Solo existe: con Supabase responde 404
 * para que nadie pueda crear sesiones paralelas. /api/auth/courier-pin es una ruta propia y
 * tiene prioridad sobre este catch-all.
 */
async function sendResetPassword(to: string, url: string): Promise<void> {
  const sender = resolveEmailSender(undefined, { binding: await getEmailBinding() });
  if (!sender) {
    console.error("[auth] recuperación: no hay proveedor de correo configurado");
    return;
  }
  await sender.send({ to, ...buildResetEmail(url, await loadBrand()) });
}

async function sendVerificationEmail(to: string, url: string): Promise<void> {
  const sender = resolveEmailSender(undefined, { binding: await getEmailBinding() });
  if (!sender) {
    console.error("[auth] confirmación: no hay proveedor de correo configurado");
    return;
  }
  await sender.send({ to, ...buildVerifyEmail(url, await loadBrand()) });
}

async function handle(req: Request): Promise<Response> {
  if (!usesD1()) return NextResponse.json({ error: "No encontrado" }, { status: 404 });
  const auth = await getAuth(sendResetPassword, sendVerificationEmail);
  return auth.handler(req);
}

export const GET = handle;
export const POST = handle;
