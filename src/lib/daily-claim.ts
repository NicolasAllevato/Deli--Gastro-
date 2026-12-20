import type { createAdminClient } from "@/utils/db/admin";

type Db = ReturnType<typeof createAdminClient>;

const BA_OFFSET_MS = 3 * 60 * 60 * 1000;

/** Día calendario de Buenos Aires (AAAA-MM-DD) que contiene a `now`. */
export const buenosAiresDay = (now: Date): string => new Date(now.getTime() - BA_OFFSET_MS).toISOString().slice(0, 10);

const keyOf = (prefix: string, now: Date): string => `${prefix}${buenosAiresDay(now)}`;

/** ¿Ya hay un reclamo de hoy con ese prefijo? Es una lectura barata para cortar antes de trabajar; el reclamo atómico es `claimDay`. */
export async function dayClaimed(db: Db, prefix: string, now: Date): Promise<boolean> {
  const res = await db.from("global_config").select("key").eq("key", keyOf(prefix, now)).maybeSingle();
  if (res.error) throw new Error("No se pudo leer el reclamo del día.");
  return res.data !== null;
}

/** Reclama el día con una fila de clave única en `global_config`: de dos corridas simultáneas solo una lo consigue. */
export async function claimDay(db: Db, prefix: string, now: Date): Promise<boolean> {
  const res = await db
    .from("global_config")
    .upsert({ key: keyOf(prefix, now), value: { at: now.toISOString() } }, { onConflict: "key", ignoreDuplicates: true })
    .select("key");
  if (res.error) throw new Error("No se pudo reservar el día.");
  return (res.data ?? []).length === 1;
}

/** Libera el día para que el próximo tick reintente. Mejor esfuerzo: si falla, el día queda gastado. */
export async function releaseDay(db: Db, prefix: string, now: Date): Promise<void> {
  try {
    await db.from("global_config").delete().eq("key", keyOf(prefix, now));
  } catch (error: unknown) {
    console.error("[reclamo-diario] no se pudo liberar el día", error instanceof Error ? error.name : "error");
  }
}

/** Borra los reclamos de días anteriores del mismo prefijo (nunca los de otro). Un fallo no frena el trabajo. */
export async function purgeOldClaims(db: Db, prefix: string, now: Date): Promise<void> {
  try {
    await db.from("global_config").delete().like("key", `${prefix}%`).lt("key", keyOf(prefix, now));
  } catch (error: unknown) {
    console.error("[reclamo-diario] no se pudieron limpiar los reclamos viejos", error instanceof Error ? error.name : "error");
  }
}

export type OncePerDay<T> = { ran: false } | { ran: true; result: T };

/**
 * Corre `task` una sola vez por día aunque el cron pase cada 15 minutos. Si la tarea lanza, o `failed(result)` dice que quedó trabajo por una
 * lectura fallida, se libera el día para reintentar en el próximo tick.
 */
export async function runOncePerDay<T>(db: Db, prefix: string, now: Date, task: () => Promise<T>, failed: (result: T) => boolean = () => false): Promise<OncePerDay<T>> {
  if (await dayClaimed(db, prefix, now)) return { ran: false };
  if (!(await claimDay(db, prefix, now))) return { ran: false };
  await purgeOldClaims(db, prefix, now);
  try {
    const result = await task();
    if (failed(result)) await releaseDay(db, prefix, now);
    return { ran: true, result };
  } catch (error: unknown) {
    await releaseDay(db, prefix, now);
    throw error;
  }
}
