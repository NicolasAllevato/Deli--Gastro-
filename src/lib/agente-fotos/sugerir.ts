import type { VisionLLM } from "../agent/types.ts";
import { costoDeTotal, costoUsd } from "./costo.ts";
import type { FotoEntrada } from "./limits.ts";
import { parsearRespuesta, hayRespuesta, type SugerenciaFoto } from "./parse.ts";
import { armarMensajes, recortarCatalogo, type ProductoCatalogo } from "./prompt.ts";

export class SugerirFotosError extends Error {}

export interface ResultadoSugerir {
  sugerencias: SugerenciaFoto[];
  tokens: number;
  costoUsd: number;
}

/** Consulta al modelo por un pedido (hasta 5 fotos). No guarda nada ni asigna platos: solo devuelve sugerencias validadas. */
export async function sugerirFotos(llm: VisionLLM, modelo: string, catalogo: readonly ProductoCatalogo[], fotos: readonly FotoEntrada[]): Promise<ResultadoSugerir> {
  const productos = recortarCatalogo(catalogo);
  if (productos.length === 0) throw new SugerirFotosError("No hay productos activos para relacionar con las fotos.");
  const { message, tokens, usage } = await llm.chat(armarMensajes(productos, fotos), []);
  const sugerencias = parsearRespuesta(message.content, fotos.map((f) => f.id), productos.map((p) => p.id));
  if (!hayRespuesta(sugerencias)) throw new SugerirFotosError("La IA no devolvió una respuesta válida. Probá de nuevo o asigná los platos a mano.");
  return { sugerencias, tokens, costoUsd: usage ? costoUsd(modelo, usage) : costoDeTotal(modelo, tokens) };
}
