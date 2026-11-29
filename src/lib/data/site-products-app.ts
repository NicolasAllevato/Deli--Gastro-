/** Productos del sitio desde la app: binding D1 único (getDb). Las rutas y el publicador no tocan el binding directo. */
import type { Actor } from "./actor.ts";
import { createProductsRepo, type ProductsRepo } from "./site-products.ts";
import type { SqlDatabase } from "./sql.ts";

async function appDb(): Promise<SqlDatabase> {
  const { getDb } = await import("./db.ts");
  return getDb();
}

export const siteProductsApp = {
  repo: async (actor: Actor): Promise<ProductsRepo> => createProductsRepo(await appDb(), actor),
};
