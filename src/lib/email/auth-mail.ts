import { resolveEmailSender } from "@/lib/daily-summary/email";
import { getEmailBinding } from "@/lib/daily-summary/email-binding";
import { buildResetEmail } from "@/lib/auth/reset-email";
import { buildVerifyEmail } from "@/lib/auth/verify-email";
import { clientMailUrl } from "@/lib/auth/client-links";
import { loadBrand } from "./brand-server.ts";

/** Envíos de los mails de cuenta (recuperar contraseña y confirmar email) con el proveedor del local. */
export async function sendResetPassword(to: string, url: string): Promise<void> {
  const sender = resolveEmailSender(undefined, { binding: await getEmailBinding() });
  if (!sender) {
    console.error("[auth] recuperación: no hay proveedor de correo configurado");
    return;
  }
  await sender.send({ to, ...buildResetEmail(clientMailUrl(url, process.env.PEDIDOS_URL), await loadBrand()) });
}

export async function sendVerificationEmail(to: string, url: string): Promise<void> {
  const sender = resolveEmailSender(undefined, { binding: await getEmailBinding() });
  if (!sender) {
    console.error("[auth] confirmación: no hay proveedor de correo configurado");
    return;
  }
  await sender.send({ to, ...buildVerifyEmail(clientMailUrl(url, process.env.PEDIDOS_URL), await loadBrand()) });
}
