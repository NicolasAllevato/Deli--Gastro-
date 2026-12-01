import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { isDemoMode } from "@/lib/demo/mode";
import { createDemoAdminClient } from "@/lib/demo/server-client";
import { createD1AdminClient } from "@/lib/d1-admin-client";

/**
 * Cliente con privilegio de sistema sobre la base de la app. Toda consulta va a D1 (única fuente de
 * datos); solo el modo demo usa una base en memoria. Conserva la forma de supabase-js (`.from().select()`),
 * pero no hay ningún servicio de Supabase detrás.
 */
export function createAdminClient(): SupabaseClient<Database> {
  if (isDemoMode()) return createDemoAdminClient();
  return createD1AdminClient();
}
