import type { createAdminClient } from "@/utils/db/admin";

type Db = ReturnType<typeof createAdminClient>;

export const WINBACK_ENABLED_KEY = "winback_activo";

/**
 * Interruptor guardado como `{ activo }` (un booleano suelto lo guarda D1 como 0/1): sin fila, encendido; un valor ilegible cuenta como apagado
 * (falla cerrado).
 */
export function parseWinbackEnabled(found: boolean, raw: unknown): boolean {
  if (!found) return true;
  return typeof raw === "object" && raw !== null && (raw as { activo?: unknown }).activo === true;
}

export async function readWinbackEnabled(db: Db): Promise<boolean> {
  const res = await db.from("global_config").select("value").eq("key", WINBACK_ENABLED_KEY).maybeSingle();
  if (res.error) throw new Error("No se pudo leer el interruptor.");
  return parseWinbackEnabled(res.data !== null, res.data?.value);
}

export async function saveWinbackEnabled(db: Db, enabled: boolean): Promise<void> {
  const res = await db.from("global_config").upsert([{ key: WINBACK_ENABLED_KEY, value: { activo: enabled } }], { onConflict: "key" });
  if (res.error) throw new Error("No se pudo guardar el interruptor.");
}
