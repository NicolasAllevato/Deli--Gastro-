/** Promociones del sitio desde la app: binding D1 único (getDb). Las rutas y el publicador no tocan el binding directo. */
import type { Actor } from "./actor.ts";
import { createPromosRepo, type PromosRepo } from "./site-promos.ts";
import type { SqlDatabase } from "./sql.ts";

async function appDb(): Promise<SqlDatabase> {
  const { getDb } = await import("./db.ts");
  return getDb();
}

export const sitePromosApp = {
  repo: async (actor: Actor): Promise<PromosRepo> => createPromosRepo(await appDb(), actor),
};
