/** Mail de confirmación de cuenta del portal de clientes (el link de Better Auth vence a la hora y sirve una vez). */
import { DEFAULT_BRAND, renderEmail, type EmailBrand } from "../email/template.ts";

export interface VerifyEmail {
  subject: string;
  text: string;
  html: string;
}

export function buildVerifyEmail(url: string, brand: EmailBrand = DEFAULT_BRAND): VerifyEmail {
  const { html, text } = renderEmail(
    {
      title: "Confirmá tu email",
      paragraphs: [
        `Para activar tu cuenta de ${brand.name} confirmá tu email con el botón. Hasta que lo hagas no vas a poder ingresar.`,
        "El link vence en 1 hora y sirve una sola vez.",
      ],
      cta: { label: "Confirmar mi email", url },
      footnote: "Si no creaste una cuenta, ignorá este correo.",
    },
    brand,
  );
  return { subject: `Confirmá tu cuenta de ${brand.name}`, text, html };
}
