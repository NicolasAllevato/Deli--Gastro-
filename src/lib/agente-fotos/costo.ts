/** Costo estimado en USD de una llamada (los tokens de razonamiento cuentan como salida). Precios por millón de tokens (entrada/salida); un modelo desconocido se cobra como el más caro. */
const PRECIOS: Readonly<Record<string, { entrada: number; salida: number }>> = {
  "gpt-6-luna": { entrada: 0.1, salida: 0.5 },
  "gpt-6.1-terra": { entrada: 1, salida: 5 },
  "gpt-6.2-sol": { entrada: 2, salida: 10 },
  "gpt-4o-mini": { entrada: 0.15, salida: 0.6 },
  "gpt-4.1-mini": { entrada: 0.4, salida: 1.6 },
  "gpt-4.1-nano": { entrada: 0.1, salida: 0.4 },
  "gpt-4.1": { entrada: 2, salida: 8 },
  "gpt-4o": { entrada: 2.5, salida: 10 },
};
const PRECIO_DESCONOCIDO = PRECIOS["gpt-4o"];

export interface UsoTokens {
  promptTokens: number;
  completionTokens: number;
}

export function costoUsd(modelo: string, uso: UsoTokens): number {
  const precio = PRECIOS[modelo] ?? PRECIO_DESCONOCIDO;
  const usd = (Math.max(0, uso.promptTokens) * precio.entrada + Math.max(0, uso.completionTokens) * precio.salida) / 1_000_000;
  return Math.round(usd * 1e6) / 1e6;
}

/** Si el proveedor no desglosa los tokens, se asume todo como entrada al precio de salida: nunca subestima. */
export function costoDeTotal(modelo: string, tokens: number): number {
  const precio = PRECIOS[modelo] ?? PRECIO_DESCONOCIDO;
  return Math.round((Math.max(0, tokens) * precio.salida) / 1e6 * 1e6) / 1e6;
}
