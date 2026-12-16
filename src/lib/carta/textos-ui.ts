import type { Idioma } from "./traducciones.ts";

export interface TextosUi {
  nombreIdioma: string;
  titulo: string;
  lema: string;
  selector: string;
  preciosVigentes: (fecha: string) => string;
  /** Aclaración de la moneda: el «$» es peso argentino (en español no hace falta). */
  moneda: string | null;
  verPdf: string;
  falla: string;
  /** Sello de los platos aptos celíacos. */
  sinTacc: string;
}

/** Textos fijos de la página. Los nombres de idioma van en su propio idioma. */
export const TEXTOS_UI: Record<Idioma, TextosUi> = {
  es: {
    nombreIdioma: "Español",
    titulo: "Nuestra carta",
    lema: "Sabores de cancha. Mesa de barrio. Pizza bien hecha.",
    selector: "Idioma de la carta",
    preciosVigentes: (fecha) => `Precios vigentes al ${fecha}. Sujetos a cambios.`,
    moneda: null,
    verPdf: "Descargar PDF",
    falla: "No pudimos cargar la carta en este momento. Probá de nuevo en un rato o mirala en PDF.",
    sinTacc: "Sin TACC",
  },
  en: {
    nombreIdioma: "English",
    titulo: "Our menu",
    lema: "Flavors from the pitch. A neighborhood table. Pizza done right.",
    selector: "Menu language",
    preciosVigentes: (fecha) => `Prices valid as of ${fecha}. Subject to change.`,
    moneda: "Prices in Argentine pesos (ARS)",
    verPdf: "Download PDF",
    falla: "We couldn't load the menu right now. Please try again in a moment or open the PDF.",
    sinTacc: "Gluten free",
  },
  pt: {
    nombreIdioma: "Português",
    titulo: "Nosso cardápio",
    lema: "Sabores de campo. Mesa de bairro. Pizza bem feita.",
    selector: "Idioma do cardápio",
    preciosVigentes: (fecha) => `Preços vigentes em ${fecha}. Sujeitos a alterações.`,
    moneda: "Preços em pesos argentinos (ARS)",
    verPdf: "Baixar PDF",
    falla: "Não conseguimos carregar o cardápio agora. Tente de novo em instantes ou abra o PDF.",
    sinTacc: "Sem glúten",
  },
};
