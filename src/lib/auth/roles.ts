import type { User } from "@supabase/supabase-js";

/**
 * Roles soportados por la aplicación.
 *
 * El rol se guarda en `app_metadata.role` (NO en `user_metadata`).
 * `app_metadata` lo arma el servidor desde la fila del usuario en D1 (data/session.ts), así que
 * nadie se auto-otorga el rol "admin" desde el cliente; `user_metadata`, en cambio, es editable
 * por el propio usuario.
 */
export type UserRole = "admin" | "cliente" | "repartidor";

const DEFAULT_ROLE: UserRole = "cliente";

/**
 * Extrae el rol de un usuario de forma segura.
 * Sólo confía en `app_metadata` (controlado por el server). Nunca lee
 * `user_metadata`, que el propio usuario puede modificar.
 */
export function getUserRole(user: Pick<User, "app_metadata"> | null | undefined): UserRole {
  const rawRole = user?.app_metadata?.role;
  if (rawRole === "admin" || rawRole === "repartidor") return rawRole;
  return DEFAULT_ROLE;
}

export function isAdmin(user: Pick<User, "app_metadata"> | null | undefined): boolean {
  return getUserRole(user) === "admin";
}
