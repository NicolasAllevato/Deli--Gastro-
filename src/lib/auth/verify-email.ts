/** Mail de confirmación de cuenta del portal de clientes (el link de Better Auth vence a la hora y sirve una vez). */
import { DEFAULT_BRAND, renderEmail, type EmailBrand } from "../email/template.ts";

export interface VerifyEmail {
  subject: string;
  text: string;
  html: string;
}

/** `whatsappLast4`: el alta vino del link del bot y confirmar une ese WhatsApp a la cuenta: el mail lo dice y avisa que no se confirme si el número no es suyo. */
export function buildVerifyEmail(url: string, brand: EmailBrand = DEFAULT_BRAND, whatsappLast4?: string | null): VerifyEmail {
  const { html, text } = renderEmail(
    {
      title: "Confirmá tu email",
      paragraphs: [
        `Para activar tu cuenta de ${brand.name} confirmá tu email con el botón. Hasta que lo hagas no vas a poder ingresar.`,
        ...(whatsappLast4 ? [`Al confirmar, unimos a tu cuenta el WhatsApp que termina en ${whatsappLast4}. Si no es tu número, no confirmes.`] : []),
        "El link vence en 1 hora y sirve una sola vez.",
      ],
      cta: { label: "Confirmar mi email", url },
      footnote: "Si no creaste una cuenta, ignorá este correo.",
    },
    brand,
  );
  return { subject: `Confirmá tu cuenta de ${brand.name}`, text, html };
}
