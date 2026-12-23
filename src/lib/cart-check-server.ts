import type { createAdminClient } from "@/utils/db/admin";
import { checkCartLines, type CartCheck, type CheckProduct } from "@/lib/cart-check";
import type { LineOptionInput } from "@/lib/order-options";
import { docenaConfigFrom, loadModifierCatalog } from "@/lib/order-options-server";
import { readConfig } from "@/lib/orders-server";
import { promoScheduleFromConfig } from "@/lib/promos-schedule";

type Db = ReturnType<typeof createAdminClient>;

/** Estado de hoy de cada línea de un carrito guardado: sigue igual, cambió de precio, o ya no se puede pedir (con el motivo). */
export async function checkCart(db: Db, items: ReadonlyArray<{ productId: string; options?: readonly LineOptionInput[] }>): Promise<CartCheck[]> {
  const ids = [...new Set(items.map((i) => i.productId))];
  const [{ data }, config] = await Promise.all([db.from("products").select("id, name, price, fudo_id, is_active, show_in_portal, category_id").in("id", ids), readConfig(db)]);
  const products = (data ?? []) as CheckProduct[];
  const docena = docenaConfigFrom(config);
  const fudoIds = products.flatMap((p) => (p.fudo_id != null ? [Number(p.fudo_id)] : []));
  const catalog = await loadModifierCatalog(db, fudoIds, { skipPromoGroups: docena ? new Set([docena.docenaFudoId]) : undefined });
  const categoryIds = [...new Set(products.flatMap((p) => (p.category_id ? [p.category_id] : [])))];
  const { data: categories } = categoryIds.length ? await db.from("categories").select("id, name").in("id", categoryIds) : { data: [] };
  const categoryName = new Map((categories ?? []).map((c) => [String(c.id), String(c.name)]));
  return checkCartLines(items, products, catalog, docena, { schedule: promoScheduleFromConfig(config), now: new Date(), categoryName });
}
