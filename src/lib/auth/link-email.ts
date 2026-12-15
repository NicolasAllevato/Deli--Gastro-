/** Aviso al titular de la cuenta cuando se vincula un WhatsApp (cuenta única): si no fue él, tiene dónde desvincularlo. */
import { DEFAULT_BRAND, renderEmail, type EmailBrand } from "../email/template.ts";

export interface LinkedEmail {
  subject: string;
  text: string;
  html: string;
}

export function buildLinkedEmail(maskedPhone: string, profileUrl: string | undefined, brand: EmailBrand = DEFAULT_BRAND): LinkedEmail {
  const { html, text } = renderEmail(
    {
      title: "Vinculaste un WhatsApp a tu cuenta",
      paragraphs: [
        `El WhatsApp ${maskedPhone} quedó vinculado a tu cuenta: los puntos, el saldo y los pedidos de ese número ahora suman acá.`,
        "Si no fuiste vos, desvinculalo desde tu perfil o escribiendo DESVINCULAR desde ese WhatsApp, y avisale al local.",
      ],
      ...(profileUrl ? { cta: { label: "Ir a mi perfil", url: profileUrl } } : {}),
    },
    brand,
  );
  return { subject: `Se vinculó un WhatsApp a tu cuenta de ${brand.name}`, text, html };
}
