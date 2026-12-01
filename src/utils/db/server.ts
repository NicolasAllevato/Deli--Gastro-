import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { isDemoMode } from "@/lib/demo/mode";
import { createDemoServerClient } from "@/lib/demo/server-client";
import { createD1SessionClient } from "@/lib/d1-session-client";

/** Cliente "de sesión" del servidor: el usuario sale de la cookie de Better Auth (D1). En demo, de la cookie demo. */
export async function createClient(): Promise<SupabaseClient<Database>> {
  if (isDemoMode()) return createDemoServerClient();
  return createD1SessionClient();
}
