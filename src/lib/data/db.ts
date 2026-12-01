import type { SqlDatabase } from "./sql.ts";

/**
 * ÚNICO punto del código que toca el binding D1 (`env.DB`). Prohibido fuera
 * de src/lib/data por ESLint (no-restricted-imports) y por
 * tests/data-guard.test.ts.
 */
export async function getDb(): Promise<SqlDatabase> {
  // Import dinámico (como email-binding.ts): el módulo no se carga fuera de Cloudflare (tests, demo).
  const { getCloudflareContext } = await import("@opennextjs/cloudflare");
  const { env } = await getCloudflareContext({ async: true });
  const db = (env as unknown as { DB?: SqlDatabase }).DB;
  if (!db) throw new Error("Binding D1 'DB' no configurado");
  return db;
}
