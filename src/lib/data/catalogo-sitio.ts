/** Productos de la app (= de Fudo) con precio y estado, para comparar contra las cartas del sitio. Solo lectura, solo staff. */
import { requireStaff, type Actor } from "./actor.ts";
import type { SqlDatabase } from "./sql.ts";

export interface CartaAppProductRow {
  id: string;
  name: string;
  priceCents: number;
  isActive: boolean;
}

export async function listAppProductsForCartas(db: SqlDatabase, actor: Actor): Promise<CartaAppProductRow[]> {
  requireStaff(actor);
  const { results } = await db
    .prepare("SELECT id, name, price_cents, is_active FROM products ORDER BY name")
    .all<{ id: string; name: string; price_cents: number; is_active: number }>();
  return results.map((r) => ({ id: r.id, name: r.name, priceCents: r.price_cents, isActive: r.is_active === 1 }));
}
