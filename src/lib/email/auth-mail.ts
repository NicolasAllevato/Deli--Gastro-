import { resolveEmailSender } from "@/lib/daily-summary/email";
import { getEmailBinding } from "@/lib/daily-summary/email-binding";
import { buildResetEmail } from "@/lib/auth/reset-email";
import { buildVerifyEmail } from "@/lib/auth/verify-email";
import { buildLinkedEmail } from "@/lib/auth/link-email";
import { buildWelcomeEmail, type WelcomeMessage } from "@/lib/auth/welcome-email";
import { clientMailUrl } from "@/lib/auth/client-links";
import { loadBrand } from "./brand-server.ts";
import { pendingSignupLast4App } from "../data/client-link-app.ts";

/** Envíos de los mails de cuenta (recuperar contraseña y confirmar email) con el proveedor del local. */
export async function sendResetPassword(to: string, url: string): Promise<void> {
  const sender = resolveEmailSender(undefined, { binding: await getEmailBinding() });
  if (!sender) {
    console.error("[auth] recuperación: no hay proveedor de correo configurado");
    return;
  }
  await sender.send({ to, ...buildResetEmail(clientMailUrl(url, process.env.PEDIDOS_URL), await loadBrand()) });
}

export async function sendVerificationEmail(to: string, url: string, pendingLast4: (email: string) => Promise<string | null> = pendingSignupLast4App): Promise<void> {
  const sender = resolveEmailSender(undefined, { binding: await getEmailBinding() });
  if (!sender) {
    console.error("[auth] confirmación: no hay proveedor de correo configurado");
    return;
  }
  let last4: string | null;
  try {
    last4 = await pendingLast4(to);
  } catch (error: unknown) {
    // Sin los 4 dígitos se confirmaría una unión sin verla. No se tira: el error delataría que la cuenta existe; el cliente pide el reenvío.
    console.error("[auth] confirmación: no se pudo leer la unión pendiente, no se manda el mail", error instanceof Error ? error.name : "error");
    return;
  }
  await sender.send({ to, ...buildVerifyEmail(clientMailUrl(url, process.env.PEDIDOS_URL), await loadBrand(), last4) });
}

/** Bienvenida del personal nuevo. A diferencia de los otros, tira si no hay proveedor: el admin tiene que enterarse de que no salió. */
export async function sendStaffWelcomeMail(message: WelcomeMessage): Promise<void> {
  const sender = resolveEmailSender(undefined, { binding: await getEmailBinding() });
  if (!sender) throw new Error("No hay proveedor de correo configurado");
  const { to, ...content } = message;
  await sender.send({ to, ...buildWelcomeEmail(content, await loadBrand()) });
}

/** Aviso de que se vinculó un WhatsApp a la cuenta. Sin proveedor de correo no hace nada: quien lo llama lo trata como mejor esfuerzo. */
export async function sendWhatsappLinkedMail(to: string, maskedPhone: string, profileUrl: string | undefined): Promise<void> {
  const sender = resolveEmailSender(undefined, { binding: await getEmailBinding() });
  if (!sender) {
    console.error("[auth] aviso de vinculación: no hay proveedor de correo configurado");
    return;
  }
  await sender.send({ to, ...buildLinkedEmail(maskedPhone, profileUrl, await loadBrand()) });
}
