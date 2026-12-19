import { z } from "zod";
import { limpiarTexto, MAX_ALTERNATIVAS } from "./limits.ts";

export type Confianza = "alta" | "media" | "baja";

export interface SugerenciaFoto {
  /** Id que mandó el navegador para esa foto. */
  id: string;
  /** Producto elegido por el modelo (ya validado contra el catálogo); null = ninguno. */
  productoId: string | null;
  confianza: Confianza;
  /** Hasta 3 ids del catálogo, sin repetir y sin el producto elegido. */
  alternativas: string[];
  motivo: string;
}

const SIN_MOTIVO = "La IA no explicó su elección.";
const SIN_RESPUESTA = "La IA no devolvió una respuesta para esta foto.";

const entradaSchema = z.object({
  foto: z.number().int(),
  producto: z.number().int().nullable().optional(),
  confianza: z.string().optional(),
  alternativas: z.array(z.unknown()).optional(),
  motivo: z.string().optional(),
});

function extraerJson(contenido: string): unknown {
  const inicio = contenido.indexOf("{");
  const fin = contenido.lastIndexOf("}");
  if (inicio < 0 || fin <= inicio) return null;
  try {
    return JSON.parse(contenido.slice(inicio, fin + 1));
  } catch {
    return null;
  }
}

const sinSugerencia = (id: string, motivo: string): SugerenciaFoto => ({ id, productoId: null, confianza: "baja", alternativas: [], motivo });

/**
 * Valida la respuesta del modelo. Todo número que no esté en el catálogo (1..N) se descarta, una foto repetida cuenta
 * una sola vez y las fotos sin entrada válida quedan «sin plato»: lo que diga el modelo nunca llega sin pasar por acá.
 */
export function parsearRespuesta(contenido: string | null, fotoIds: readonly string[], productoIds: readonly string[]): SugerenciaFoto[] {
  const crudo = extraerJson(contenido ?? "") as { fotos?: unknown } | null;
  const lista = Array.isArray(crudo?.fotos) ? crudo.fotos : [];
  const porFoto = new Map<number, SugerenciaFoto>();
  const idDeNumero = (n: unknown): string | null =>
    typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= productoIds.length ? productoIds[n - 1] : null;

  for (const item of lista) {
    const entrada = entradaSchema.safeParse(item);
    if (!entrada.success) continue;
    const { foto, producto, confianza, alternativas, motivo } = entrada.data;
    const id = fotoIds[foto - 1];
    if (id === undefined || porFoto.has(foto)) continue;
    const elegido = idDeNumero(producto);
    const alts = [...new Set((alternativas ?? []).map(idDeNumero).filter((x): x is string => x !== null && x !== elegido))].slice(0, MAX_ALTERNATIVAS);
    const nivel: Confianza = confianza === "alta" || confianza === "media" ? confianza : "baja";
    porFoto.set(foto, {
      id,
      productoId: elegido,
      confianza: elegido === null ? "baja" : nivel,
      alternativas: alts,
      motivo: limpiarTexto(motivo, 140) || SIN_MOTIVO,
    });
  }
  return fotoIds.map((id, i) => porFoto.get(i + 1) ?? sinSugerencia(id, SIN_RESPUESTA));
}

/** ¿Hubo al menos una respuesta aprovechable? Si no, el pedido se considera fallido. */
export const hayRespuesta = (sugerencias: readonly SugerenciaFoto[]): boolean => sugerencias.some((s) => s.motivo !== SIN_RESPUESTA);
