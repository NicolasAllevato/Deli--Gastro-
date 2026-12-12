import { normalizarClave, textosTraducibles, traduccionEfectiva, type TraduccionTexto } from "./traducciones.ts";

export interface FilaTraduccion {
  texto: string;
  en: string;
  pt: string;
  /** Lo que dice la base en código ("" si no hay): para guardar solo lo que difiere. */
  baseEn: string;
  basePt: string;
}

export interface VistaTraducciones {
  filas: FilaTraduccion[];
  /** Ajustes de textos que ya no están en la carta: el cliente los reenvía para que el guardado no los pierda. */
  otros: { texto: string; en?: string; pt?: string }[];
}

const SIN_AJUSTES: ReadonlyMap<string, TraduccionTexto> = new Map();

interface SeccionAdmin {
  titulo: string;
  columnas: readonly string[];
  estilo: "lista" | "gustos";
  nota?: string | null;
  items: readonly { nombre: string; nota?: string | null }[];
}

export function vistaTraducciones(secciones: readonly SeccionAdmin[], ajustes: ReadonlyMap<string, TraduccionTexto>): VistaTraducciones {
  const textos = textosTraducibles(secciones);
  const filas = textos.map((texto) => ({
    texto,
    en: traduccionEfectiva(texto, "en", ajustes),
    pt: traduccionEfectiva(texto, "pt", ajustes),
    baseEn: traduccionEfectiva(texto, "en", SIN_AJUSTES),
    basePt: traduccionEfectiva(texto, "pt", SIN_AJUSTES),
  }));
  const enCarta = new Set(textos.map(normalizarClave));
  const otros = [...ajustes].filter(([key]) => !enCarta.has(key)).map(([texto, tr]) => ({ texto, ...tr }));
  return { filas, otros };
}
