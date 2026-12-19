import type { FotoEntrada } from "./limits.ts";
import { MAX_ALTERNATIVAS } from "./limits.ts";
import type { SugerenciaFoto } from "./parse.ts";
import { recortarCatalogo, type ProductoCatalogo } from "./prompt.ts";

const normalizar = (v: string): string => v.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const palabras = (v: string): string[] => normalizar(v).split(" ").filter((t) => t.length > 2 && !/^\d+$/.test(t));

/** Suma simple y estable del texto: el demo tiene que dar siempre la misma respuesta para la misma foto. */
const huella = (texto: string): number => [...texto].reduce((acc, c) => (acc * 31 + c.charCodeAt(0)) % 1_000_003, 7);

/**
 * Respuesta simulada para el modo demo (sin red y sin gasto): compara las palabras del nombre del archivo y la carpeta
 * con las de cada producto. Con coincidencia sugiere el plato; sin ella dice «ninguno» y ofrece tres alternativas fijas.
 */
export function sugerirFotosDemo(catalogo: readonly ProductoCatalogo[], fotos: readonly FotoEntrada[]): SugerenciaFoto[] {
  const productos = recortarCatalogo(catalogo);
  return fotos.map((foto): SugerenciaFoto => {
    const pista = new Set(palabras(`${foto.nombre} ${foto.carpeta}`));
    const puntajes = productos
      .map((p, i) => ({ p, i, puntos: palabras(p.nombre).filter((t) => pista.has(t)).length }))
      .sort((a, b) => b.puntos - a.puntos || a.i - b.i);
    const mejor = puntajes[0];
    if (mejor && mejor.puntos > 0) {
      return {
        id: foto.id,
        productoId: mejor.p.id,
        confianza: mejor.puntos >= 2 ? "alta" : "media",
        alternativas: puntajes.slice(1, 1 + MAX_ALTERNATIVAS).map((x) => x.p.id),
        motivo: `Simulado: el nombre se parece a «${mejor.p.nombre}».`,
      };
    }
    const inicio = productos.length > 0 ? huella(foto.nombre) % productos.length : 0;
    const alternativas = productos.length === 0 ? [] : Array.from({ length: Math.min(MAX_ALTERNATIVAS, productos.length) }, (_, k) => productos[(inicio + k) % productos.length].id);
    return { id: foto.id, productoId: null, confianza: "baja", alternativas, motivo: "Simulado: no se distingue el plato." };
  });
}
