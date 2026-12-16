import { anon, cartaApp, dataFor, fromCents, usesD1 } from "@/lib/data";
import { createAdminClient } from "@/utils/db/admin";
import { isPortalVisible } from "@/lib/catalog/visibility";
import { seccionesDesdeCarta, seccionesDesdeCategorias } from "./build";
import type { CartaPdfSection } from "./render";

/**
 * Secciones de la carta pública (PDF y web): la carta estructurada y, si no hay, los productos del portal por categoría.
 * Precios siempre vivos desde los productos. El modo demo no tiene la tabla de la carta: va directo por categorías.
 */
export async function cargarSeccionesCarta(): Promise<CartaPdfSection[]> {
  const actor = anon();
  if (!usesD1()) return seccionesDemo();
  const estructurada = seccionesDesdeCarta(await cartaApp.publica(actor));
  if (estructurada.length > 0) return estructurada;
  const data = await dataFor(actor);
  const [products, categories] = await Promise.all([data.catalog.products(), data.catalog.categories()]);
  return seccionesDesdeCategorias(
    products.map((p) => ({ name: p.name, price: fromCents(p.price_cents), category_id: p.category_id, sin_tacc: p.sin_tacc === 1 })),
    categories,
  );
}

async function seccionesDemo(): Promise<CartaPdfSection[]> {
  const db = createAdminClient();
  const [categorias, productos] = await Promise.all([
    db.from("categories").select("id, name").eq("is_active", true),
    db.from("products").select("*").eq("is_active", true),
  ]);
  if (categorias.error) throw new Error(categorias.error.message);
  if (productos.error) throw new Error(productos.error.message);
  return seccionesDesdeCategorias(
    (productos.data ?? []).filter(isPortalVisible).map((p) => ({ name: p.name, price: Number(p.price), category_id: p.category_id, sin_tacc: p.sin_tacc === true })),
    categorias.data ?? [],
  );
}
