/**
 * Opciones de una promo definidas en el admin («elegir 6 empanadas», «elegir 1 bebida»). Lógica pura: sin base de datos;
 * la lectura está en `order-options-server.ts` y el guardado en `/api/admin/promos-opciones`.
 *
 * Los grupos propios entran al mismo `ModifierCatalog` que los de Fudo, con ids desplazados (`CUSTOM_ID_BASE`): así el
 * contrato `option_id` numérico del carrito, la API y el bot no cambia y nunca choca con un id de Fudo.
 */
import type { ModifierCatalog, ModifierGroupRow, ModifierOptionRow } from "./order-options.ts";

export const CUSTOM_ID_BASE = 1_000_000_000;
export const MAX_GROUPS_PER_PROMO = 6;
export const MAX_ITEMS_PER_GROUP = 60;
/** Tope de productos que elige el cliente por unidad de promo (suma de todos los grupos): lo que acepta el bot (30 opciones por línea) y por debajo de la API (40). «24 empanadas + 2 gaseosas» entra. */
export const MAX_OPTIONS_PER_UNIT = 30;
export const MAX_GROUP_QUANTITY = MAX_OPTIONS_PER_UNIT;

export const optionsPerUnitMessage = (total: number): string =>
  `Una promo admite hasta ${MAX_OPTIONS_PER_UNIT} productos elegidos por unidad (sumando todos los grupos): ahora hay ${total}. Bajá alguna cantidad.`;

export const customGroupId = (rowId: number): number => CUSTOM_ID_BASE + rowId;
export const customOptionId = (rowId: number): number => CUSTOM_ID_BASE + rowId;
export const isCustomId = (id: number): boolean => id >= CUSTOM_ID_BASE;
export const rowIdOf = (publicId: number): number => publicId - CUSTOM_ID_BASE;

/** Un grupo con un solo producto no se elige: viene incluido (la pizza que ya nombra la promo). Cuenta los cargados, no los activos. */
export const isIncludedGroup = (itemCount: number): boolean => itemCount === 1;

export interface PromoGroupRow {
  id: number;
  product_fudo_id: number;
  name: string;
  quantity: number;
  position: number;
}

export interface PromoItemRow {
  id: number;
  group_id: number;
  product_fudo_id: number;
  position: number;
}

/** Producto de Fudo que se puede elegir: `name` y `active` salen de Fudo (products o fudo_modifier_options). */
export interface EligibleProduct {
  fudo_id: number;
  name: string;
  active: boolean;
  /** Producto de la app equivalente, si existe: así los reportes cuentan lo elegido junto a las ventas sueltas. */
  app_product_id: string | null;
}

const byPosition = <T extends { position: number; id: number }>(a: T, b: T): number => a.position - b.position || a.id - b.id;

/**
 * Catálogo con los grupos propios de cada promo por encima del de Fudo. Una promo con grupos propios REEMPLAZA a los de
 * Fudo; si todos son de un solo producto (lo incluido, `fixed`), no hay elección propia y se suman a los de Fudo. `skip` = productos que nunca se reemplazan (la docena). Un producto elegible que ya no existe queda inactivo.
 */
export function overlayPromoGroups(
  native: ModifierCatalog,
  input: { groups: readonly PromoGroupRow[]; items: readonly PromoItemRow[]; eligible: ReadonlyMap<number, EligibleProduct>; skip?: ReadonlySet<number> },
): ModifierCatalog {
  const groupsByProduct = new Map(native.groupsByProduct);
  const groups = new Map(native.groups);
  const options = new Map(native.options);
  const customByPromo = new Map<number, PromoGroupRow[]>();
  for (const g of [...input.groups].sort(byPosition)) {
    if (input.skip?.has(g.product_fudo_id)) continue;
    customByPromo.set(g.product_fudo_id, [...(customByPromo.get(g.product_fudo_id) ?? []), g]);
  }

  for (const [promoFudoId, promoGroups] of customByPromo) {
    const nativeGroupIds = new Set(native.groupsByProduct.get(promoFudoId) ?? []);
    const isFixed = (g: PromoGroupRow): boolean => isIncludedGroup(input.items.filter((i) => i.group_id === g.id).length);
    const ownIds = promoGroups.map((g) => customGroupId(g.id));
    groupsByProduct.set(promoFudoId, promoGroups.every(isFixed) ? [...ownIds, ...nativeGroupIds] : ownIds);
    for (const g of promoGroups) {
      const row: ModifierGroupRow = { fudo_id: customGroupId(g.id), name: g.name, min_qty: g.quantity, max_qty: g.quantity, custom: true, ...(isFixed(g) ? { fixed: true } : {}) };
      groups.set(row.fudo_id, row);
      for (const item of input.items.filter((i) => i.group_id === g.id).sort(byPosition)) {
        const product = input.eligible.get(item.product_fudo_id);
        const nativeGroup = [...native.options.values()].find(
          (o) => nativeGroupIds.has(o.group_fudo_id) && o.product_fudo_id === item.product_fudo_id && o.is_active !== false && o.is_active !== 0,
        );
        const option: ModifierOptionRow = {
          fudo_id: customOptionId(item.id),
          group_fudo_id: row.fudo_id,
          product_fudo_id: item.product_fudo_id,
          name: product?.name ?? "Producto no disponible",
          price_cents: 0,
          position: item.position,
          is_active: product?.active ?? false,
          native_group_fudo_id: nativeGroup?.group_fudo_id ?? null,
          app_product_id: product?.app_product_id ?? null,
        };
        options.set(option.fudo_id, option);
      }
    }
  }
  return { groupsByProduct, groups, options };
}

export interface PromoProblem {
  groupName: string;
  message: string;
}

/** Grupos propios que hoy no se pueden cumplir (sin productos activos): la promo no se puede pedir y el admin lo ve. */
export function promoOptionProblems(
  groups: ReadonlyArray<{ name: string; quantity: number; items: ReadonlyArray<{ active: boolean }> }>,
): PromoProblem[] {
  return groups.flatMap((g) => {
    const active = g.items.filter((i) => i.active).length;
    if (g.items.length === 0) return [{ groupName: g.name, message: `«${g.name}» no tiene productos: la promo no se puede pedir.` }];
    if (active === 0) return [{ groupName: g.name, message: `«${g.name}» se quedó sin productos activos en Fudo: la promo no se puede pedir.` }];
    return [];
  });
}
