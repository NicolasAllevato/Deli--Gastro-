import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { isDemoMode } from "@/lib/demo/mode";
import { createDemoBrowserClient } from "@/lib/demo/browser-client";
import { createD1BrowserClient } from "@/lib/d1-browser-client";

/** Cliente del navegador: solo sesión (Better Auth en /api/auth). Los datos se piden a las rutas /api. */
export function createClient(): SupabaseClient<Database> {
  if (isDemoMode()) return createDemoBrowserClient();
  return createD1BrowserClient();
}
