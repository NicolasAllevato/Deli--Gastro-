/** Carta traducida para el PDF: mismo traductor y ajustes del local que la carta web. Puro (sin base ni red). */
import type { Idioma, Traductor } from "../carta/traducciones.ts";
import { TEXTOS_UI } from "../carta/textos-ui.ts";
import type { CartaPdfInput, CartaPdfSection } from "./render.ts";

export function traducirSecciones(secciones: readonly CartaPdfSection[], tr: Traductor, idioma: Idioma): CartaPdfSection[] {
  return secciones.map((s) => ({
    ...s,
    titulo: tr(s.titulo, idioma),
    columnas: s.columnas.map((c) => tr(c, idioma)),
    nota: s.nota ? tr(s.nota, idioma) : s.nota,
    items: s.items.map((i) => ({ ...i, nombre: tr(i.nombre, idioma), nota: i.nota ? tr(i.nota, idioma) : i.nota })),
  }));
}

/** Entrada del render en el idioma pedido; en español queda como siempre (sin tocar textos ni pie). */
export function entradaPdf(secciones: CartaPdfSection[], tr: Traductor, idioma: Idioma, fecha: string): CartaPdfInput {
  if (idioma === "es") return { secciones, footer: `Precios vigentes al ${fecha}. Sujetos a cambios.` };
  const ui = TEXTOS_UI[idioma];
  return {
    secciones: traducirSecciones(secciones, tr, idioma),
    footer: [ui.preciosVigentes(fecha), ui.moneda].filter(Boolean).join(" "),
    sufijoUnico: tr("c/u", idioma),
    lema: ui.lema,
  };
}

/** Nombre del archivo descargado: el español conserva el de siempre. */
export const nombreArchivoPdf = (idioma: Idioma): string => (idioma === "es" ? "carta-la-gambeta.pdf" : `carta-la-gambeta-${idioma}.pdf`);
