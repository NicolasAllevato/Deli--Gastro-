import type { ModifierCatalog, ModifierOptionRow } from "./order-options.ts";

/**
 * Opciones de un producto tal como las ve el portal del cliente: sin tablas `fudo_*` crudas, solo lo activo.
 * Lógica pura (sin base de datos): la lectura está en `portal-options-server.ts`.
 */
export interface PortalOption {
  id: number;
  name: string;
  priceCents: number;
}

export interface PortalOptionGroup {
  groupId: number;
  name: string;
  min: number;
  /** `null` = sin tope. */
  max: number | null;
  options: PortalOption[];
  /** Grupo definido en el admin: cantidad exacta a elegir, sin recargo. */
  exact?: boolean;
}

export interface ProductOptions {
  groups: PortalOptionGroup[];
  /** Docena: el total entre todos los grupos tiene que ser exactamente este. `null` = rige min/max por grupo. */
  requiredTotal: number | null;
  /** Motivo por el que la promo no se puede pedir ahora (un grupo propio sin productos activos). El portal no deja agregarla. */
  unavailable?: string;
  /** Lo que ya viene en la promo sin elegir nada («1 Grande de muzzarella»): solo se muestra. */
  included?: string[];
}

/** Cantidad elegida por id de opción. */
export type Selection = Readonly<Record<number, number>>;

const isActive = (v: boolean | number | null | undefined): boolean => v !== false && v !== 0;
// Fudo termina algunos nombres con «($0)»: es un dato técnico, no algo para mostrar.
export const cleanOptionName = (name: string): string => name.replace(/\s*\(\$\s*\d+\)/g, "").trim();

/** Grupos de opciones de un producto con opciones activas; `null` si no lleva nada para elegir. */
export function buildProductOptions(
  catalog: ModifierCatalog,
  productFudoId: number | null,
  docena: { isDocena: boolean; units: number },
): ProductOptions | null {
  if (productFudoId === null) return null;
  const groups: PortalOptionGroup[] = [];
  const included: string[] = [];
  let unavailable: string | undefined;
  for (const groupId of catalog.groupsByProduct.get(productFudoId) ?? []) {
    const group = catalog.groups.get(groupId);
    if (!group) continue;
    const options = [...catalog.options.values()]
      .filter((o: ModifierOptionRow) => o.group_fudo_id === groupId && isActive(o.is_active))
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
      .map((o) => ({ id: o.fudo_id, name: cleanOptionName(o.name), priceCents: o.price_cents }));
    if (options.length === 0) {
      if (group.custom) unavailable = `No se puede pedir por ahora: «${cleanOptionName(group.name)}» no tiene productos disponibles.`;
      continue;
    }
    if (group.fixed) {
      included.push(`${group.min_qty ?? 1} ${options[0]!.name}`);
      continue;
    }
    if (group.custom) {
      groups.push({ groupId, name: cleanOptionName(group.name), min: group.min_qty ?? 0, max: group.max_qty ?? null, options, exact: true });
      continue;
    }
    groups.push(
      docena.isDocena
        ? { groupId, name: cleanOptionName(group.name), min: 0, max: docena.units, options }
        : { groupId, name: cleanOptionName(group.name), min: Math.max(0, group.min_qty ?? 0), max: group.max_qty ?? null, options },
    );
  }
  if (groups.length === 0 && !unavailable) return null;
  return { groups, requiredTotal: docena.isDocena ? docena.units : null, ...(unavailable ? { unavailable } : {}), ...(included.length > 0 ? { included } : {}) };
}

export const groupCount = (group: PortalOptionGroup, selection: Selection): number =>
  group.options.reduce((sum, o) => sum + (selection[o.id] ?? 0), 0);

export const selectionTotal = (po: ProductOptions, selection: Selection): number =>
  po.groups.reduce((sum, g) => sum + groupCount(g, selection), 0);

/** Lo que falta o sobra para poder agregar; `null` si la selección ya cumple. Mismas reglas que `validateLineOptions`. */
export function selectionProblem(po: ProductOptions, selection: Selection): string | null {
  if (po.unavailable) return po.unavailable;
  if (po.requiredTotal !== null) {
    const total = selectionTotal(po, selection);
    if (total === po.requiredTotal) return null;
    return total < po.requiredTotal ? `Faltan ${po.requiredTotal - total}` : `Sobran ${total - po.requiredTotal}`;
  }
  for (const g of po.groups) {
    const n = groupCount(g, selection);
    if (g.exact && n !== g.min) return n < g.min ? `Faltan ${g.min - n} de «${g.name}»` : `Sobran ${n - g.min} de «${g.name}»`;
    if (n < g.min) return `Elegí ${g.min} de «${g.name}»`;
    if (g.max !== null && n > g.max) return `Hasta ${g.max} de «${g.name}»`;
  }
  return null;
}

/** Opciones listas para el carrito y para la API (sin las que quedaron en 0). */
export function selectionToOptions(po: ProductOptions, selection: Selection): Array<{ option_id: number; qty: number; name: string; unitPrice: number }> {
  return po.groups.flatMap((g) =>
    g.options.flatMap((o) => ((selection[o.id] ?? 0) > 0 ? [{ option_id: o.id, qty: selection[o.id]!, name: o.name, unitPrice: o.priceCents / 100 }] : [])),
  );
}
