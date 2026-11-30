/** Lectura de productos para «Cartas del sitio» sobre el binding D1 único (getDb). */
import type { Actor } from "./actor.ts";
import { listAppProductsForCartas, type CartaAppProductRow } from "./catalogo-sitio.ts";
import type { SqlDatabase } from "./sql.ts";

async function appDb(): Promise<SqlDatabase> {
  const { getDb } = await import("./db.ts");
  return getDb();
}

export const catalogoSitioApp = {
  products: async (actor: Actor): Promise<CartaAppProductRow[]> => listAppProductsForCartas(await appDb(), actor),
};
