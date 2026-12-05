/**
 * Email de "olvidé mi contraseña". El link de Better Auth ya viene codificado
 * (callbackURL=%2Frestablecer): NO se vuelve a codificar (encodeURI lo dejaba en %252F y
 * Better Auth respondía "Invalid callbackURL"). En el HTML solo se escapa para el atributo.
 */
import { DEFAULT_BRAND, renderEmail, type EmailBrand } from "../email/template.ts";

export interface ResetEmail {
  subject: string;
  text: string;
  html: string;
}

export function buildResetEmail(url: string, brand: EmailBrand = DEFAULT_BRAND): ResetEmail {
  const { html, text } = renderEmail(
    {
      title: "Restablecer tu contraseña",
      paragraphs: ["Para elegir una contraseña nueva usá el botón (vence en 15 minutos y sirve una sola vez)."],
      cta: { label: "Restablecer contraseña", url },
      footnote: "Si no lo pediste, ignorá este correo.",
    },
    brand,
  );
  return { subject: `Restablecer tu contraseña de ${brand.name}`, text, html };
}
