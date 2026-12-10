/**
 * Mail de bienvenida al personal nuevo: el link es el de "restablecer contraseña" de Better Auth, pero con
 * vencimiento largo (src/lib/data/staff-welcome.ts). No se vuelve a codificar (ver reset-email.ts).
 */
import { DEFAULT_BRAND, renderEmail, type EmailBrand } from "../email/template.ts";

export const WELCOME_TTL_HOURS = 72;

export interface WelcomeEmailInput {
  name: string;
  roleLabel: string;
  /** Link de Better Auth para elegir la contraseña. */
  url: string;
}

/** Lo que se manda a una persona: destinatario más los datos del mail. */
export type WelcomeMessage = WelcomeEmailInput & { to: string };

export interface WelcomeEmail {
  subject: string;
  text: string;
  html: string;
}

export function buildWelcomeEmail(input: WelcomeEmailInput, brand: EmailBrand = DEFAULT_BRAND): WelcomeEmail {
  const loginUrl = safeOrigin(input.url);
  const greeting = input.name.trim() ? `Hola ${input.name.trim()}` : "Hola";
  const { html, text } = renderEmail(
    {
      title: `Bienvenido/a a ${brand.name}`,
      paragraphs: [
        `${greeting}, te dieron acceso al panel de ${brand.name} con el rol de ${input.roleLabel}.`,
        `Para entrar, creá tu contraseña con el botón. El enlace vence en ${WELCOME_TTL_HOURS} horas y sirve una sola vez; si venció, usá «¿Olvidaste tu contraseña?» en la pantalla de ingreso.`,
      ],
      cta: { label: "Crear mi contraseña", url: input.url },
      extraHtml: loginUrl ? loginLinkHtml(loginUrl) : undefined,
      extraText: loginUrl ? `Ingreso al panel: ${loginUrl}` : undefined,
      footnote: "Si no esperabas este mail, ignorálo: no se hace ningún cambio hasta que crees la contraseña.",
    },
    brand,
  );
  return { subject: `Bienvenido/a a ${brand.name} — creá tu contraseña`, text, html };
}

/** Dirección de ingreso (/login) en el mismo origen que el link; null si el link no es http(s). */
function safeOrigin(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? `${u.origin}/login` : null;
  } catch {
    return null;
  }
}

function loginLinkHtml(loginUrl: string): string {
  const safe = loginUrl.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  return `<p style="margin:0 0 14px;font-size:14px;line-height:21px;">Después ingresás desde <a href="${safe}">${safe}</a>.</p>`;
}
