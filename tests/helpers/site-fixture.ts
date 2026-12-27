/** Menú, grupos de opciones, vínculos y catálogo del sitio con la forma que los lee el bot (a partir de `site-data.ts`). */
import { FIXTURE_GROUPS, FIXTURE_LINKS, FIXTURE_PRODUCTS, FIXTURE_SITE_PRODUCTS, FIXTURE_SITE_PROMOS } from "./site-data.ts";
import type { MenuItem, OptionGroup, SiteLink } from "../../workers/whatsapp-bot/src/repo/types.ts";
import type { SiteCatalog } from "../../workers/whatsapp-bot/src/orders/site-catalog.ts";

export { FIXTURE_GROUPS, FIXTURE_LINKS, FIXTURE_PRODUCTS, FIXTURE_SITE_PRODUCTS, FIXTURE_SITE_PROMOS };

/** Productos activos como los devuelve `repo.menu()`; `without` saca productos por nombre (un producto dado de baja). */
export function fixtureMenu(without: readonly string[] = []): MenuItem[] {
  return FIXTURE_PRODUCTS.filter((p) => p.active && !without.includes(p.name)).map((p) => {
    const groups = FIXTURE_GROUPS.productGroups.filter((g) => g.product_fudo_id === p.fudo_id).map((g) => g.group_fudo_id);
    return { id: p.id, name: p.name, description: null, price: p.price_cents / 100, category: p.category, ...(groups.length ? { groups } : {}) };
  });
}

export function fixtureGroups(): Record<string, OptionGroup> {
  return Object.fromEntries(
    FIXTURE_GROUPS.groups.map((g) => [
      String(g.fudo_id),
      { name: g.name, min: g.min, max: g.max, options: FIXTURE_GROUPS.options.filter((o) => o.group_fudo_id === g.fudo_id).map((o) => ({ id: o.fudo_id, name: o.name })) },
    ]),
  );
}

export const fixtureLinks = (): SiteLink[] => FIXTURE_LINKS.map((l) => ({ ...l }));

export function fixtureCatalog(): SiteCatalog {
  return {
    products: FIXTURE_SITE_PRODUCTS.map((p) => ({ ...p })),
    promos: FIXTURE_SITE_PROMOS.map((p) => ({ id: p.id, name: p.name, items: p.items.map((i) => ({ name: i.name ?? i.notes ?? "", choice: i.choice })) })),
  };
}

export function productId(name: string): string {
  const found = FIXTURE_PRODUCTS.find((p) => p.name === name);
  if (!found) throw new Error(`Producto de prueba inexistente: ${name}`);
  return found.id;
}

export const groupOptionId = (groupName: string, optionName: string, promoFudoId: number): number => {
  const group = FIXTURE_GROUPS.groups.find((g) => g.name === groupName && FIXTURE_GROUPS.productGroups.some((pg) => pg.group_fudo_id === g.fudo_id && pg.product_fudo_id === promoFudoId));
  const option = FIXTURE_GROUPS.options.find((o) => o.group_fudo_id === group?.fudo_id && o.name === optionName);
  if (!option) throw new Error(`Opción de prueba inexistente: ${groupName}/${optionName}`);
  return option.fudo_id;
};

/** El mensaje exacto que llegó de producción el 26/12 a las 20:15 (cliente de prueba). */
export const REAL_MESSAGE = [
  "Pedido web",
  "¡Hola La Gambeta! Quisiera pedir:",
  "",
  "• 1 x Promo Bombazo al ángulo — $39.000",
  "   - 1 Muzzarella",
  "   - Empanadas: 2 Carne suave, 2 Carne picante, 1 Pollo, 1 Jamón y queso",
  "• 1 x Gaseosa chica, línea Seven Up — $4.000",
  "• 1 x Fainá clásica — $2.000",
  "",
  "Total estimado: $45.000",
  "",
  "Entrega: Delivery",
  "Dirección: Thames 1234, piso: 3, depto: B",
  "Pago: Efectivo",
  "Nombre: CLIENTE PRUEBA",
  "Aclaraciones: PRUEBA-NO HACER",
].join("\n");

