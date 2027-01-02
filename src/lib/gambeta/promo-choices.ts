/**
 * Lo que el cliente elige dentro de cada promo (bebidas, gustos), publicado al sitio en `choices` para que lo muestre y lo deje elegir.
 * Los ids de grupo y opción son los mismos que usa el bot en `quote_order`. Puro: sin base ni red.
 */
import type { ModifierCatalog } from "../order-options.ts";

export interface SiteChoice {
  id: number;
  name: string;
  quantity: number;
  options: { id: number; name: string }[];
}

export const MAX_CHOICE_GROUPS = 6;
export const MAX_CHOICE_OPTIONS = 40;
export const MAX_CHOICE_QUANTITY = 30;
const MAX_NAME = 80;

const isActive = (v: boolean | number | null | undefined): boolean => v !== false && v !== 0;
const cleanName = (name: string): string => name.replace(/\s*\(\$\s*\d+\)/g, "").replace(/\s+/g, " ").trim().slice(0, MAX_NAME);

/**
 * Grupos efectivos de la promo (los propios del admin reemplazan a los de Fudo) que se pueden publicar: obligatorios, con cantidad
 * definida (propios: su cantidad; de Fudo: mínimo igual al máximo) y con opciones activas. Un grupo ambiguo no se publica: el bot
 * sigue preguntando por él. `null` si no queda ninguno.
 */
export function choicesFromCatalog(catalog: ModifierCatalog, productFudoId: number): SiteChoice[] | null {
  const out: SiteChoice[] = [];
  for (const groupId of catalog.groupsByProduct.get(productFudoId) ?? []) {
    const group = catalog.groups.get(groupId);
    // Lo incluido no se elige: el sitio ya lo muestra como componente fijo de la promo.
    if (!group || group.fixed) continue;
    const quantity = group.custom ? group.min_qty : group.min_qty !== null && group.min_qty === group.max_qty ? group.min_qty : null;
    if (quantity === null || !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_CHOICE_QUANTITY) continue;
    const options = [...catalog.options.values()]
      .filter((o) => o.group_fudo_id === groupId && isActive(o.is_active))
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
      .map((o) => ({ id: o.fudo_id, name: cleanName(o.name) }))
      .filter((o) => o.name.length > 0);
    // El grupo de Fudo de las bebidas incluidas se llama «bebidas promo»: el sitio lo muestra como «Bebidas».
    const name = /bebida/i.test(group.name) ? "Bebidas" : cleanName(group.name);
    if (options.length === 0 || options.length > MAX_CHOICE_OPTIONS || !name) continue;
    out.push({ id: groupId, name, quantity, options });
  }
  return out.length > 0 ? out.slice(0, MAX_CHOICE_GROUPS) : null;
}

/** `choices` tal como lo devuelve el sitio; algo que no tiene la forma esperada se lee como «sin elecciones». */
export function parseSiteChoices(raw: unknown): SiteChoice[] | null {
  if (!Array.isArray(raw)) return null;
  const groups = raw.flatMap((g): SiteChoice[] => {
    if (typeof g !== "object" || g === null) return [];
    const { id, name, quantity, options } = g as Record<string, unknown>;
    if (typeof id !== "number" || typeof name !== "string" || typeof quantity !== "number" || !Array.isArray(options)) return [];
    const list = options.flatMap((o) => (typeof o === "object" && o !== null && typeof (o as { id?: unknown }).id === "number" && typeof (o as { name?: unknown }).name === "string" ? [{ id: (o as { id: number }).id, name: (o as { name: string }).name }] : []));
    return [{ id, name, quantity, options: list }];
  });
  return groups.length > 0 ? groups : null;
}

/** Mismas elecciones (orden incluido): evita republicar sin cambios. */
export const sameChoices = (a: SiteChoice[] | null, b: SiteChoice[] | null): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export function describeChoices(choices: SiteChoice[] | null): string {
  return choices ? choices.map((g) => `${g.quantity} de ${g.name}`).join(", ") : "sin elecciones";
}
