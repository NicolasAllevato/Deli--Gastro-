import type { VisionLLM } from "../agent/types.ts";
import { createOpenAI, razona, type OpenAIConfig } from "../agent/openai.ts";
import { FOTOS_MAX_TOKENS_RAZONANDO, FOTOS_MAX_TOKENS_RESPUESTA } from "./prompt.ts";

/** Arma el cliente de visión para un modelo y una clave. Es el único punto que conoce al proveedor: otro (Gemini, Claude) se enchufa acá. */
export type ProveedorFotos = (opciones: { apiKey: string; model: string }, fetchImpl?: typeof fetch) => VisionLLM;

export { razona };

/** Parámetros de la llamada según el modelo; los modelos sin razonamiento (p. ej. gpt-4o-mini) quedan como siempre. */
export function configOpenAIFotos(opciones: { apiKey: string; model: string }): OpenAIConfig {
  const base = { apiKey: opciones.apiKey, model: opciones.model, jsonMode: true };
  return razona(opciones.model)
    ? { ...base, reasoningEffort: "low", maxReplyTokens: FOTOS_MAX_TOKENS_RAZONANDO }
    : { ...base, maxReplyTokens: FOTOS_MAX_TOKENS_RESPUESTA };
}

export const proveedorOpenAI: ProveedorFotos = (opciones, fetchImpl) => createOpenAI(configOpenAIFotos(opciones), fetchImpl);
