import { createAdminClient } from "@/utils/db/admin";
import { CARTA_TRADUCCIONES_KEY, parseAjustes, type TraduccionTexto } from "./traducciones";

/** Lectura estricta (admin): si la base falla lanza, para no mostrar ni guardar sobre un vacío inventado. */
export async function leerAjustesTraduccionesEstricto(): Promise<Map<string, TraduccionTexto>> {
  const { data, error } = await createAdminClient().from("global_config").select("value").eq("key", CARTA_TRADUCCIONES_KEY).maybeSingle();
  if (error) throw new Error(error.message);
  return parseAjustes(data?.value);
}

/** Lectura para la carta pública: ante una falla se usa solo la base en código. */
export async function leerAjustesTraducciones(): Promise<Map<string, TraduccionTexto>> {
  try {
    return await leerAjustesTraduccionesEstricto();
  } catch (error: unknown) {
    console.error("[carta] no se pudieron leer las traducciones, se usa la base:", error instanceof Error ? error.message : "error");
    return new Map();
  }
}
