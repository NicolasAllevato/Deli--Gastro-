/**
 * Orden y agrupación del menú del portal. En Fudo pizzas, empanadas y fainá viven todas en
 * «Platos Principales», así que el grupo sale del nombre del producto y no solo de la categoría.
 */

import { applyGroupOrder } from "../portal-orden-menu.ts";

export const RANK = {
  promos: 0,
  pizzas: 1,
  empanadas: 2,
  faina: 3,
  platos: 4,
  cafeteria: 5,
  postres: 6,
  resto: 7,
  bebidas: 8,
} as const;

export interface MenuGroup {
  key: string;
  label: string;
  rank: number;
}

const normalize = (s: string): string => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

const BEBIDAS = /bebida|cervez|gaseosa|vinos?|tragos?|agua|jugos?|aperitivo|bebible/;
const POSTRES = /postre|helado|^dulces?/;
const PLATOS = /sandwich|hamburg|milanesa|minuta|picada|pasta|plato|entrada|calzon|tarta/;
const PIZZA = /pizza|muzza|napolitana|fugazz|calabresa|margarita|provolone|cuatro quesos|^porcion|^grande\b/;

/** Rango de una categoría por su nombre (promos primero, bebidas al final). */
export function categoryRank(name: string): number {
  const n = normalize(name);
  if (/^promo/.test(n)) return RANK.promos;
  if (BEBIDAS.test(n)) return RANK.bebidas;
  if (POSTRES.test(n)) return RANK.postres;
  if (/cafe/.test(n)) return RANK.cafeteria;
  if (/pizza/.test(n)) return RANK.pizzas;
  if (/empanada/.test(n)) return RANK.empanadas;
  if (/fain/.test(n)) return RANK.faina;
  if (PLATOS.test(n)) return RANK.platos;
  return RANK.resto;
}

/** Grupo de menú de un producto: por nombre dentro de las categorías de comida, por categoría en el resto. */
export function menuGroup(productName: string, categoryName: string | null | undefined): MenuGroup {
  const label = categoryName?.trim() || "Otros";
  const catRank = categoryName ? categoryRank(categoryName) : RANK.resto;
  const byCategory = (): MenuGroup => ({ key: normalize(label), label, rank: catRank });

  if (catRank === RANK.promos || catRank === RANK.bebidas || catRank === RANK.postres || catRank === RANK.cafeteria) {
    return byCategory();
  }
  const n = normalize(productName);
  // Fainá antes que pizza: «Faina Calabresa» es fainá.
  if (/fain/.test(n)) return { key: "faina", label: "Fainá", rank: RANK.faina };
  if (/empanada/.test(n)) return { key: "empanadas", label: "Empanadas", rank: RANK.empanadas };
  // «Milanesa napolitana» o «Porción de papas» son platos aunque nombren una pizza.
  if (!PLATOS.test(n) && !/papas/.test(n) && PIZZA.test(n)) return { key: "pizzas", label: "Pizzas", rank: RANK.pizzas };
  return byCategory();
}

export interface ProductGroup<P> {
  key: string;
  label: string;
  rank: number;
  items: P[];
}

/** Agrupa productos y ordena los grupos por rango (desempate: orden de aparición); `order` son las keys que el local eligió. */
export function groupProducts<P extends { name: string; category_id: string | null }>(
  products: readonly P[],
  categoryNameById: ReadonlyMap<string, string>,
  order: readonly string[] = [],
): ProductGroup<P>[] {
  const groups = new Map<string, ProductGroup<P>>();
  for (const p of products) {
    const g = menuGroup(p.name, p.category_id ? categoryNameById.get(p.category_id) : null);
    const existing = groups.get(g.key);
    if (existing) existing.items.push(p);
    else groups.set(g.key, { ...g, items: [p] });
  }
  const natural = [...groups.values()]
    .map((g, i) => ({ g, i }))
    .sort((a, b) => a.g.rank - b.g.rank || a.i - b.i)
    .map(({ g }) => g);
  return applyGroupOrder(natural, order);
}

/** Ordena categorías por rango; estable respecto al orden de entrada. */
export function sortCategories<C extends { name: string }>(categories: readonly C[]): C[] {
  return categories
    .map((c, i) => ({ c, i }))
    .sort((a, b) => categoryRank(a.c.name) - categoryRank(b.c.name) || a.i - b.i)
    .map(({ c }) => c);
}

export type SuggestionKind = "drink" | "dessert";

export interface Suggestion {
  id: string;
  name: string;
  price: number;
  image_url: string;
  kind: SuggestionKind;
}

/** Tipo de sugerencia de una categoría (bebida o postre); null si no sirve para sugerir. */
export function suggestionKind(categoryName: string): SuggestionKind | null {
  const rank = categoryRank(categoryName);
  if (rank === RANK.bebidas) return "drink";
  if (rank === RANK.postres) return "dessert";
  return null;
}

/** Hasta `limit` sugerencias fuera del carrito; si ya hay una bebida prioriza postres y viceversa. */
export function pickSuggestions(
  candidates: readonly Suggestion[],
  cart: ReadonlyArray<{ id: string }>,
  limit = 6,
): Suggestion[] {
  const inCart = new Set(cart.map((l) => l.id));
  const free = candidates.filter((c) => !inCart.has(c.id));
  const kindInCart = (k: SuggestionKind) => candidates.some((c) => c.kind === k && inCart.has(c.id));
  const preferred: SuggestionKind | null = kindInCart("drink") && !kindInCart("dessert")
    ? "dessert"
    : kindInCart("dessert") && !kindInCart("drink")
      ? "drink"
      : null;
  const drinks = free.filter((c) => c.kind === "drink");
  const desserts = free.filter((c) => c.kind === "dessert");
  const interleaved: Suggestion[] = [];
  for (let i = 0; i < Math.max(drinks.length, desserts.length); i++) {
    if (desserts[i]) interleaved.push(desserts[i]);
    if (drinks[i]) interleaved.push(drinks[i]);
  }
  const ordered = preferred ? [...free.filter((c) => c.kind === preferred), ...free.filter((c) => c.kind !== preferred)] : interleaved;
  return ordered.slice(0, limit);
}
