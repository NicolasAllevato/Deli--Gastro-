/**
 * Aviso por email al dar de baja una cuenta, con el sistema de correo que ya usa la app (Cloudflare Email Sending o Resend).
 * El cliente recibe "tu cuenta fue dada de baja y no vas a recibir más promociones"; el personal, "tu cuenta fue eliminada".
 */
import { resolveEmailSender } from "@/lib/daily-summary/email";
import { getEmailBinding } from "@/lib/daily-summary/email-binding";
import { BRAND } from "@/lib/brand";
import { DEFAULT_BRAND, escapeHtml, renderEmail } from "@/lib/email/template";
import type { Notifier } from "./api.ts";

export interface DeletedEmail {
  subject: string;
  text: string;
  html: string;
}

/** Texto según el rol de la cuenta dada de baja (`cliente` o el personal del local). */
export function buildDeletedEmail(role = "admin"): DeletedEmail {
  const contact = BRAND.contactEmail;
  const help = `Si no lo pediste vos, escribinos a ${contact}.`;
  const helpHtml = `Si no lo pediste vos, escribinos a <a href="mailto:${contact}" style="color:#711b2b;">${contact}</a>.`;
  if (role === "cliente") {
    const title = `Tu cuenta de ${DEFAULT_BRAND.name} fue dada de baja`;
    const { html, text } = renderEmail({
      title,
      paragraphs: [
        `Tu cuenta de ${DEFAULT_BRAND.name} fue dada de baja y no vas a recibir más promociones. Ya no podés ingresar con ella.`,
        "Si querés frenar cualquier mensaje promocional en tu número de WhatsApp, respondé BAJA.",
        "Conservamos el historial de tus pedidos por motivos contables y legales.",
        help,
      ],
    });
    return { subject: title, text, html: withMailto(html, help, helpHtml) };
  }
  const title = `Tu cuenta de ${DEFAULT_BRAND.name} fue eliminada`;
  const { html, text } = renderEmail({
    title,
    paragraphs: [`Tu usuario de ${DEFAULT_BRAND.name} fue eliminado y ya no podés ingresar.`, help],
  });
  return { subject: title, text, html: withMailto(html, help, helpHtml) };
}

/** renderEmail escapa el texto; el aviso necesita el mail como link, así que se reemplaza esa frase ya escapada. */
function withMailto(html: string, help: string, helpHtml: string): string {
  return html.replace(escapeHtml(help), helpHtml);
}

/**
 * Función que manda el aviso, o undefined si no hay proveedor de correo (el aviso se omite). Si el envío falla, la capa de datos
 * lo registra y la baja sigue siendo válida.
 */
export async function accountDeletedNotifier(): Promise<Notifier | undefined> {
  const sender = resolveEmailSender(undefined, { binding: await getEmailBinding() });
  if (!sender) return undefined;
  return async ({ email, role }) => sender.send({ to: email, ...buildDeletedEmail(role) });
}
