/**
 * Idiomas de la carta web. Módulo puro (sin base ni red): lo usan la página pública, el admin y las rutas.
 * Prioridad de cada texto: ajuste del local > base en código > el mismo texto en español (nunca vacío).
 */
import { z } from "zod";
import { TRADUCCIONES_BASE } from "./traducciones-base.ts";

export const IDIOMAS = ["es", "en", "pt"] as const;
export type Idioma = (typeof IDIOMAS)[number];
export type IdiomaTraducido = Exclude<Idioma, "es">;

export const CARTA_TRADUCCIONES_KEY = "carta_traducciones";
export const MAX_ENTRADAS = 400;
export const MAX_TEXTO = 200;

export interface TraduccionTexto {
  en?: string;
  pt?: string;
}
/** Ajustes guardados: texto en español -> sus traducciones. */
export type AjustesTraducciones = Record<string, TraduccionTexto>;

export function esIdioma(valor: unknown): valor is Idioma {
  return typeof valor === "string" && (IDIOMAS as readonly string[]).includes(valor);
}

/** Clave de búsqueda: sin espacios de más, en minúsculas (conserva tildes) y sin paréntesis externos. */
export function normalizarClave(texto: string): string {
  let t = texto.trim().replace(/\s+/g, " ").toLowerCase();
  while (t.length > 1 && t.startsWith("(") && t.endsWith(")")) t = t.slice(1, -1).trim();
  return t;
}

const BASE = new Map<string, { en: string; pt: string }>(
  Object.entries(TRADUCCIONES_BASE).map(([es, tr]) => [normalizarClave(es), { en: tr.en, pt: tr.pt }]),
);

const textoTraducido = z.string().trim().min(1).max(MAX_TEXTO);

/** Cuerpo del guardado: reemplaza todos los ajustes. Estricto: topes de cantidad y de largo. */
export const ajustesSchema = z
  .record(z.string().trim().min(1).max(MAX_TEXTO), z.object({ en: textoTraducido.optional(), pt: textoTraducido.optional() }).strict())
  .refine((mapa) => Object.keys(mapa).length <= MAX_ENTRADAS, { message: `Máximo ${MAX_ENTRADAS} traducciones.` });

/** Lee lo guardado (objeto o JSON); lo inválido se descarta en vez de romper la carta. */
export function parseAjustes(raw: unknown): Map<string, TraduccionTexto> {
  let valor = raw;
  if (typeof valor === "string") {
    try {
      valor = JSON.parse(valor);
    } catch {
      return new Map();
    }
  }
  const salida = new Map<string, TraduccionTexto>();
  if (typeof valor !== "object" || valor === null || Array.isArray(valor)) return salida;
  for (const [clave, entrada] of Object.entries(valor)) {
    if (salida.size >= MAX_ENTRADAS) break;
    const key = normalizarClave(clave);
    if (!key || clave.length > MAX_TEXTO || typeof entrada !== "object" || entrada === null) continue;
    const tr = entrada as Record<string, unknown>;
    const limpio: TraduccionTexto = {};
    for (const id of ["en", "pt"] as const) {
      const v = tr[id];
      if (typeof v === "string" && v.trim() && v.trim().length <= MAX_TEXTO) limpio[id] = v.trim();
    }
    if (limpio.en || limpio.pt) salida.set(key, limpio);
  }
  return salida;
}

/** Valor guardable: los textos que difieren de la base (el resto vuelve a la base). */
export function ajustesParaGuardar(editado: ReadonlyMap<string, TraduccionTexto>): AjustesTraducciones {
  const salida: AjustesTraducciones = {};
  for (const [texto, tr] of editado) {
    const base = BASE.get(normalizarClave(texto));
    const entrada: TraduccionTexto = {};
    for (const id of ["en", "pt"] as const) {
      const v = tr[id]?.trim();
      if (v && v !== base?.[id]) entrada[id] = v;
    }
    if (entrada.en || entrada.pt) Object.defineProperty(salida, texto, { value: entrada, enumerable: true, writable: true, configurable: true });
  }
  return salida;
}

export type Traductor = (texto: string, idioma: Idioma) => string;

export function crearTraductor(ajustes: ReadonlyMap<string, TraduccionTexto> = new Map()): Traductor {
  return (texto, idioma) => {
    if (idioma === "es") return texto;
    const key = normalizarClave(texto);
    return ajustes.get(key)?.[idioma] ?? BASE.get(key)?.[idioma] ?? texto;
  };
}

/** Traducción efectiva de un texto en un idioma, o "" si no tiene (ni ajuste ni base). */
export function traduccionEfectiva(texto: string, idioma: IdiomaTraducido, ajustes: ReadonlyMap<string, TraduccionTexto>): string {
  const key = normalizarClave(texto);
  return ajustes.get(key)?.[idioma] ?? BASE.get(key)?.[idioma] ?? "";
}

interface SeccionTextos {
  titulo: string;
  columnas: readonly string[];
  estilo: "lista" | "gustos";
  nota?: string | null;
  items: readonly { nombre: string; nota?: string | null }[];
}

/** Textos únicos de la carta que se traducen (títulos, columnas, notas, nombres y «c/u»), en orden de aparición. */
export function textosTraducibles(secciones: readonly SeccionTextos[]): string[] {
  const vistos = new Map<string, string>();
  const agregar = (t: string | null | undefined) => {
    const limpio = t?.trim();
    if (!limpio) return;
    const key = normalizarClave(limpio);
    if (key && !vistos.has(key)) vistos.set(key, limpio);
  };
  for (const s of secciones) {
    agregar(s.titulo);
    s.columnas.forEach(agregar);
    agregar(s.nota);
    if (s.estilo === "gustos") agregar("c/u");
    for (const i of s.items) {
      agregar(i.nombre);
      agregar(i.nota);
    }
  }
  return [...vistos.values()];
}
