import type { Actor } from "./actor.ts";
import { createSiteCategoriesStore, type SiteCategoriesStore } from "./site-categories.ts";
import type { SqlDatabase } from "./sql.ts";

async function appDb(): Promise<SqlDatabase> {
  const { getDb } = await import("./db.ts");
  return getDb();
}

export const siteCategoriesApp = {
  store: async (actor: Actor): Promise<SiteCategoriesStore> => createSiteCategoriesStore(await appDb(), actor),
};
