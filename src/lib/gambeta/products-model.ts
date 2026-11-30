/**
 * Edición de productos del sitio desde la app: modelo y plan PUROS (sin red ni base).
 *
 * REGLAS (leer antes de tocar):
 * 1. El `PUT /products/:id` del sitio REEMPLAZA `variants[]` y `prices[]` (lo que falta se elimina). Por eso, si cambia
 *    algo de variantes o precios, se manda SIEMPRE la lista completa armada desde la copia local (ids reales de lo que
 *    existe + `new:x` de lo nuevo), nunca una lista parcial. Un `amount` null se conserva (= «Consultar»).
 * 2. Nunca se elimina sin confirmación explícita: sin `confirmDeletes` para ese producto, lo que falta en la copia local
 *    se vuelve a incluir en la lista (sigue en el sitio) y queda como «baja pendiente». Las corridas automáticas nunca
 *    confirman.
 * 3. Los precios y el estado activo SIEMPRE salen de Fudo (Fudo → app → sitio, por los vínculos de publish-plan.ts). El editor maneja
 *    nombre, descripción y variantes; no toca precios. Una variante nueva queda sin precio («Consultar») hasta vincularla a un
 *    producto de Fudo. Una variante vinculada no se puede eliminar desde acá. El PUT de cada producto se arma UNA sola vez.
 * 4. `review_status`/`review_note` del producto se devuelven tal cual (el sitio los fuerza a «ok» si no vienen).
 */
import type { EditPrice, EditProduct, EditVariant } from "../data/site-products.ts";
import type { SiteProduct } from "./schemas.ts";

export type { EditPrice, EditProduct, EditVariant };

export const NEW_ID_PREFIX = "new:";
export const isNewId = (id: string): boolean => id.startsWith(NEW_ID_PREFIX);
export const PRICE_CHANNELS = ["salon", "delivery", "ambos"] as const;

export const formatPesos = (n: number): string => `$${Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;
const CHANNEL_NAME: Record<string, string> = { salon: "salón", delivery: "delivery", ambos: "salón y delivery" };
export const channelLabel = (c: string): string => CHANNEL_NAME[c] ?? c;
const money = (n: number | null): string => (n === null ? "Consultar" : formatPesos(n));
const isOn = (flag: boolean | number | null | undefined): boolean => flag !== false && flag !== 0;

/** Copia local de un producto del sitio (variantes en el orden del sitio). */
export function editFromSite(product: SiteProduct, categoryId: string): EditProduct {
  const variants = product.variants
    .map((v, i) => ({ v, i }))
    .sort((a, b) => (a.v.sort_order ?? a.i) - (b.v.sort_order ?? b.i) || a.i - b.i)
    .map(({ v }) => ({ id: v.id, label: v.label }));
  const review = (product as Record<string, unknown>).review_note;
  return {
    siteId: product.id,
    categoryId,
    name: product.name,
    description: product.description ?? "",
    reviewStatus: typeof product.review_status === "string" && product.review_status ? product.review_status : null,
    reviewNote: typeof review === "string" ? review : null,
    variants,
    prices: product.prices.flatMap((p) =>
      p.id ? [{ id: p.id, variantId: p.variant_id ?? null, channel: p.channel, amount: p.amount ?? null, active: isOn(p.active) }] : [],
    ),
  };
}

export interface EditContext {
  /** Variantes (o null = sin variante) vinculadas a un producto de la app: su precio manda la app. */
  owned: ReadonlySet<string | null>;
  confirmDeletes: boolean;
}

export interface EditOutcome {
  name: string;
  description: string;
  variants: EditVariant[];
  prices: EditPrice[];
  /** Altas y cambios, legibles. */
  lines: string[];
  /** Bajas que pide la copia local (se apliquen o no). */
  removals: string[];
  removalsApplied: boolean;
  warnings: string[];
}

/** Sin copia local: el producto queda como está en el sitio. */
export function identityOutcome(site: SiteProduct): EditOutcome {
  const e = editFromSite(site, "");
  return { name: e.name, description: e.description, variants: e.variants, prices: e.prices, lines: [], removals: [], removalsApplied: false, warnings: [] };
}

const sameText = (a: string | null | undefined, b: string | null | undefined): boolean => (a ?? "").trim() === (b ?? "").trim();

/** Qué queda del producto tras aplicar la copia local sobre el sitio, y qué cambió. */
export function resolveEdit(local: EditProduct, siteProduct: SiteProduct, ctx: EditContext): EditOutcome {
  const site = editFromSite(siteProduct, local.categoryId);
  const title = siteProduct.name;
  const warnings: string[] = [];
  const lines: string[] = [];
  const removals: string[] = [];
  const apply = ctx.confirmDeletes;
  const labelOf = (id: string | null, list: readonly EditVariant[]): string | null => (id ? (list.find((v) => v.id === id)?.label ?? null) : null);
  const where = (variantId: string | null, list: readonly EditVariant[]): string => {
    const label = labelOf(variantId, list);
    return label ? `${title} · ${label}` : title;
  };

  // Variantes que faltan en la copia local.
  const localVariantIds = new Set(local.variants.map((v) => v.id));
  const missing = site.variants.map((v, index) => ({ v, index })).filter((x) => !localVariantIds.has(x.v.id));
  const ownedMissing = missing.filter((x) => ctx.owned.has(x.v.id));
  const removable = missing.filter((x) => !ctx.owned.has(x.v.id));
  for (const x of ownedMissing) warnings.push(`${title} · ${x.v.label}: está vinculada a un producto de la app; no se puede eliminar desde el editor.`);
  const appliedVariantIds = new Set(apply ? removable.map((x) => x.v.id) : []);

  const variants: EditVariant[] = local.variants.map((v) => ({ id: v.id, label: v.label.trim() }));
  const keepVariants = [...ownedMissing, ...(apply ? [] : removable)].sort((a, b) => a.index - b.index);
  for (const x of keepVariants) variants.splice(Math.min(x.index, variants.length), 0, { id: x.v.id, label: x.v.label });

  // Precios: SIEMPRE salen de Fudo (vínculos, ver publish-plan.ts). El editor no los toca: quedan los del sitio, salvo los de
  // una variante que se elimina (se van con ella). Una variante nueva no tiene precio («Consultar») hasta vincularla a Fudo.
  const prices: EditPrice[] = site.prices.filter((p) => !(p.variantId && appliedVariantIds.has(p.variantId))).map((p) => ({ ...p }));

  const name = local.name.trim();
  const description = local.description.trim();
  if (!sameText(name, site.name)) lines.push(`${title}: nombre → «${name}»`);
  if (!sameText(description, site.description)) lines.push(`${title}: descripción editada`);
  const siteVariantById = new Map(site.variants.map((v) => [v.id, v]));
  for (const v of variants) {
    const old = siteVariantById.get(v.id);
    if (isNewId(v.id)) lines.push(`${title}: variante nueva «${v.label}» (precio: Consultar hasta vincularla a Fudo)`);
    else if (old && !sameText(old.label, v.label)) lines.push(`${title}: variante «${old.label}» → «${v.label}»`);
  }
  const keptOrder = variants.filter((v) => siteVariantById.has(v.id)).map((v) => v.id);
  if (keptOrder.join("|") !== site.variants.filter((v) => keptOrder.includes(v.id)).map((v) => v.id).join("|")) lines.push(`${title}: orden de variantes`);

  for (const x of removable) {
    const n = site.prices.filter((p) => p.variantId === x.v.id).length;
    removals.push(`${title}: variante «${x.v.label}»${n > 0 ? ` y sus ${n} precio${n === 1 ? "" : "s"}` : ""}`);
  }
  return { name, description, variants, prices, lines, removals, removalsApplied: apply && removals.length > 0, warnings };
}

/** Bajas que haría guardar `after` respecto de `before` (para el diálogo de confirmación de la pantalla). Solo variantes. */
export function removedItems(before: EditProduct, after: EditProduct, ownedVariantIds: ReadonlySet<string | null> = new Set()): string[] {
  const afterV = new Set(after.variants.map((v) => v.id));
  return before.variants
    .filter((v) => !afterV.has(v.id) && !ownedVariantIds.has(v.id))
    .map((v) => {
      const n = before.prices.filter((p) => p.variantId === v.id).length;
      return `Variante «${v.label}»${n > 0 ? ` y sus ${n} precio${n === 1 ? "" : "s"}` : ""}`;
    });
}

/** Ids reales que el sitio le dio a las variantes nuevas (por etiqueta); null si no se puede asegurar. */
export function resolveNewIds(local: EditProduct, site: SiteProduct): { variants: Record<string, string>; prices: Record<string, string> } | null {
  const known = new Set(local.variants.map((v) => v.id));
  const variants: Record<string, string> = {};
  const used = new Set<string>();
  for (const v of local.variants.filter((x) => isNewId(x.id))) {
    const hit = site.variants.find((s) => !known.has(s.id) && !used.has(s.id) && sameText(s.label.toLowerCase(), v.label.toLowerCase()));
    if (!hit) return null;
    used.add(hit.id);
    variants[v.id] = hit.id;
  }
  return { variants, prices: {} };
}
