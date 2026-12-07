/**
 * «Categorías y orden de la carta» hacia el sitio web (`PUT/POST /categories` y `PUT /products/:id`, ver
 * docs/INTEGRACION.md del sitio). Armado y comparación puros; lo que publica nunca lanza.
 *
 * Reglas de seguridad:
 * - Con las tablas de la app vacías no se publica nada ni se lee el sitio: primero se usa «Traer del sitio».
 * - El orden de los productos se manda SOLO como `sort_order` (más `review_status`/`review_note` del propio producto, porque
 *   el sitio los reescribe en cada `PUT /products`). Nunca `variants` ni `prices`: el sitio los conserva si no vienen, y
 *   si vinieran REEMPLAZARÍAN la lista completa.
 * - El orden se compara en términos relativos y se reparte sobre los mismos valores que ya tiene el sitio: no se mandan
 *   cambios si el orden ya es el pedido, y un cambio toca solo los productos que se movieron de lugar.
 * - Las categorías no se borran: se ocultan (`active: false`).
 */
import { CATEGORY_NAME_MAX, CATEGORY_SUBTITLE_MAX } from "./categories-limits.ts";
import { GambetaError, type GambetaClient } from "./client.ts";
import type { SiteCategory, SiteProduct } from "./schemas.ts";

export const NEW_CATEGORY_PREFIX = "new:";
export { CATEGORY_NAME_MAX, CATEGORY_SUBTITLE_MAX };
/** Tope de llamadas al sitio por corrida; lo que sobra queda para la siguiente. */
export const MAX_CATEGORY_OPS = 60;

export interface AppSiteCategory {
  siteId: string;
  name: string;
  subtitle: string;
  visible: boolean;
  sortOrder: number;
}

export interface AppProductOrder {
  siteProductId: string;
  siteCategoryId: string;
  name: string;
  sortOrder: number;
}

export interface CategoriesState {
  categories: AppSiteCategory[];
  products: AppProductOrder[];
}

export const isNewCategoryId = (id: string): boolean => id.startsWith(NEW_CATEGORY_PREFIX);

const str = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const isActive = (flag: unknown): boolean => flag === true || flag === 1;

/** Ordena por `sortOrder` y, a igualdad, deja el orden en que vinieron. */
function byOrder<T extends { sortOrder: number }>(items: readonly T[]): T[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => a.item.sortOrder - b.item.sortOrder || a.index - b.index)
    .map((x) => x.item);
}

/**
 * Reparte `sort_order` entre los ítems en el orden deseado, reusando los valores que el sitio ya tiene (los ítems nuevos
 * toman valores por encima del máximo). Con valores repetidos no hay orden relativo confiable: se renumera desde el mínimo.
 * Devuelve solo lo que cambia respecto de `current`.
 */
export function assignSlots(desiredIds: readonly string[], current: ReadonlyMap<string, number>): Map<string, number> {
  const known = desiredIds.filter((id) => current.has(id)).map((id) => current.get(id) as number);
  const sorted = [...known].sort((a, b) => a - b);
  const hasDuplicates = sorted.some((v, i) => i > 0 && v === sorted[i - 1]);
  const base = sorted.length > 0 ? sorted[0] : 0;
  const slots: number[] = hasDuplicates ? [] : [...sorted];
  let next = (sorted.length > 0 ? sorted[sorted.length - 1] : -1) + 1;
  for (let i = 0; slots.length < desiredIds.length; i++) {
    if (hasDuplicates) slots.push(base + i);
    else slots.push(next++);
  }
  const out = new Map<string, number>();
  desiredIds.forEach((id, i) => {
    if (current.get(id) !== slots[i]) out.set(id, slots[i]);
  });
  return out;
}

export type CategoryOp =
  | { kind: "category-create"; appId: string; name: string; body: Record<string, unknown> }
  | { kind: "category-update"; siteId: string; name: string; fields: Array<"nombre" | "subtítulo" | "visibilidad" | "orden">; body: Record<string, unknown> }
  | { kind: "product-order"; siteId: string; name: string; body: Record<string, unknown> };

export interface CategoriesPlan {
  ops: CategoryOp[];
  warnings: string[];
}

const productOrderBody = (site: SiteProduct, sortOrder: number): Record<string, unknown> => {
  const body: Record<string, unknown> = { sort_order: sortOrder };
  // El sitio reescribe el estado de revisión en cada PUT /products (por defecto lo marca «ok»): se devuelve el que tiene.
  if (typeof site.review_status === "string" && site.review_status) {
    body.review_status = site.review_status;
    const note = (site as Record<string, unknown>).review_note;
    body.review_note = typeof note === "string" ? note : null;
  }
  return body;
};

/** Plan puro: qué mandar al sitio para que su carta quede como la de la app. Vacío si la app no tiene nada cargado. */
export function planCategories(app: CategoriesState, site: readonly SiteCategory[]): CategoriesPlan {
  const ops: CategoryOp[] = [];
  const warnings: string[] = [];
  if (app.categories.length === 0 && app.products.length === 0) return { ops, warnings };

  const siteById = new Map(site.map((c) => [c.id, c]));
  const desired = byOrder(app.categories);

  // Orden de categorías: lugares ya usados por el sitio; las altas toman lugares nuevos al final del rango.
  const currentOrder = new Map<string, number>();
  site.forEach((c, i) => currentOrder.set(c.id, c.sort_order ?? i));
  const slots = assignSlots(
    desired.map((c) => c.siteId),
    currentOrder,
  );
  const wantedOrder = (id: string): number | undefined => slots.get(id);

  for (const cat of desired) {
    if (isNewCategoryId(cat.siteId)) {
      const name = cat.name.trim().slice(0, CATEGORY_NAME_MAX);
      if (!name) continue;
      const body: Record<string, unknown> = { name, active: cat.visible };
      const subtitle = cat.subtitle.trim();
      if (subtitle) body.subtitle = subtitle;
      const order = wantedOrder(cat.siteId);
      if (order !== undefined) body.sort_order = order;
      ops.push({ kind: "category-create", appId: cat.siteId, name, body });
      continue;
    }
    const current = siteById.get(cat.siteId);
    if (!current) {
      warnings.push(`La categoría «${cat.name}» ya no existe en el sitio.`);
      continue;
    }
    const fields: Array<"nombre" | "subtítulo" | "visibilidad" | "orden"> = [];
    const body: Record<string, unknown> = {};
    if (cat.name.trim() && cat.name.trim() !== str(current.name)) {
      body.name = cat.name.trim().slice(0, CATEGORY_NAME_MAX);
      fields.push("nombre");
    }
    if (cat.subtitle.trim() !== str(current.subtitle)) {
      body.subtitle = cat.subtitle.trim().slice(0, CATEGORY_SUBTITLE_MAX);
      fields.push("subtítulo");
    }
    if (cat.visible !== isActive(current.active)) {
      body.active = cat.visible;
      fields.push("visibilidad");
    }
    const order = wantedOrder(cat.siteId);
    if (order !== undefined) {
      body.sort_order = order;
      fields.push("orden");
    }
    if (fields.length > 0) ops.push({ kind: "category-update", siteId: cat.siteId, name: cat.name.trim() || str(current.name), fields, body });
  }

  // Orden de productos, categoría por categoría (solo los que la app tiene registrados y siguen en esa categoría del sitio).
  const siteProducts = new Map<string, { product: SiteProduct; categoryId: string; index: number }>();
  site.forEach((c) => c.products.forEach((p, index) => siteProducts.set(p.id, { product: p, categoryId: c.id, index })));
  const byCategory = new Map<string, AppProductOrder[]>();
  for (const p of byOrder(app.products)) {
    const found = siteProducts.get(p.siteProductId);
    if (!found || found.categoryId !== p.siteCategoryId) continue;
    byCategory.set(p.siteCategoryId, [...(byCategory.get(p.siteCategoryId) ?? []), p]);
  }
  for (const list of byCategory.values()) {
    const current = new Map(list.map((p) => {
      const found = siteProducts.get(p.siteProductId) as { product: SiteProduct; index: number };
      return [p.siteProductId, found.product.sort_order ?? found.index] as const;
    }));
    const changes = assignSlots(list.map((p) => p.siteProductId), current);
    for (const [productId, sortOrder] of changes) {
      const found = siteProducts.get(productId) as { product: SiteProduct };
      ops.push({ kind: "product-order", siteId: productId, name: found.product.name, body: productOrderBody(found.product, sortOrder) });
    }
  }
  return { ops, warnings };
}

/** Frase corta de lo que se publica o publicaría: «2 categorías, orden de 3 productos». */
export function categoriesSummary(ops: readonly CategoryOp[]): string[] {
  const created = ops.filter((o) => o.kind === "category-create").length;
  const updated = ops.filter((o) => o.kind === "category-update").length;
  const products = ops.filter((o) => o.kind === "product-order").length;
  const out: string[] = [];
  if (created > 0) out.push(created === 1 ? "1 categoría nueva" : `${created} categorías nuevas`);
  if (updated > 0) out.push(updated === 1 ? "1 categoría" : `${updated} categorías`);
  if (products > 0) out.push(products === 1 ? "orden de 1 producto" : `orden de ${products} productos`);
  return out;
}

/** Estado de la app a partir de `GET /catalog?all=1`. Los productos quedan en su categoría; categorías ocultas incluidas. */
export function stateFromCatalog(catalog: readonly SiteCategory[]): CategoriesState {
  const categories: AppSiteCategory[] = [];
  const products: AppProductOrder[] = [];
  catalog.forEach((c, i) => {
    categories.push({ siteId: c.id, name: str(c.name), subtitle: str(c.subtitle), visible: isActive(c.active), sortOrder: c.sort_order ?? i });
    c.products.forEach((p, j) => products.push({ siteProductId: p.id, siteCategoryId: c.id, name: str(p.name), sortOrder: p.sort_order ?? j }));
  });
  return { categories, products };
}

export interface CategoriesSource {
  read(): Promise<CategoriesState>;
  /** Marca como publicadas estas categorías (por id del sitio). */
  markPushed(siteIds: readonly string[], pushedAt: string): Promise<void>;
  /** Una categoría creada desde la app recibe su id real del sitio. */
  rekey(appId: string, siteId: string): Promise<void>;
}

export interface CategoriesImportSource {
  read(): Promise<CategoriesState>;
  addMissing(state: CategoriesState): Promise<void>;
}

export interface CategoriesImportResult {
  categories: number;
  products: number;
}

const nextOrder = (items: ReadonlyArray<{ sortOrder: number }>): number => items.reduce((max, i) => Math.max(max, i.sortOrder + 1), 0);

/**
 * «Traer del sitio»: agrega las categorías y los productos con orden que la app no tiene, al final del orden actual.
 * Lo que ya está en la app (nombres, visibilidad, orden) no se toca ni se borra.
 */
export async function importCategoriesFromSite(client: GambetaClient, source: CategoriesImportSource): Promise<CategoriesImportResult> {
  const [site, app] = await Promise.all([client.getCatalog().then(stateFromCatalog), source.read()]);
  const haveCategory = new Set(app.categories.map((c) => c.siteId));
  const haveProduct = new Set(app.products.map((p) => p.siteProductId));
  const categoryStart = nextOrder(app.categories);
  const productStart = nextOrder(app.products);
  const categories = site.categories.filter((c) => !haveCategory.has(c.siteId)).map((c, i) => ({ ...c, sortOrder: categoryStart + i }));
  const products = site.products.filter((p) => !haveProduct.has(p.siteProductId)).map((p, i) => ({ ...p, sortOrder: productStart + i }));
  if (categories.length > 0 || products.length > 0) await source.addMissing({ categories, products });
  return { categories: categories.length, products: products.length };
}

export type CategoriesStatus = "publicado" | "sin_cambios" | "error";
export interface CategoriesResult {
  status: CategoriesStatus;
  /** Lo que se publicó o se publicaría, en palabras. */
  fields: string[];
  /** Llamadas que quedaron para la próxima corrida por el tope. */
  pending?: number;
  error?: string;
}

/** Vista previa: qué se publicaría ahora. Lanza si el sitio no responde (la ruta lo muestra). Sin datos en la app, no lee el sitio. */
export async function previewCategories(client: GambetaClient, source: CategoriesSource): Promise<CategoriesResult> {
  const app = await source.read();
  if (app.categories.length === 0 && app.products.length === 0) return { status: "sin_cambios", fields: [] };
  const plan = planCategories(app, await client.getCatalog());
  const fields = categoriesSummary(plan.ops);
  return { status: fields.length > 0 ? "publicado" : "sin_cambios", fields };
}

function opError(err: unknown): string {
  return (err instanceof GambetaError ? err.message : "Error inesperado.").slice(0, 200);
}

/** Publica lo que difiere. Nunca lanza: el error queda en el resultado. Un error en un ítem no corta el resto. */
export async function publishCategories(client: GambetaClient, source: CategoriesSource, now: () => Date = () => new Date()): Promise<CategoriesResult> {
  try {
    const app = await source.read();
    if (app.categories.length === 0 && app.products.length === 0) return { status: "sin_cambios", fields: [] };
    const plan = planCategories(app, await client.getCatalog());
    if (plan.ops.length === 0) return { status: "sin_cambios", fields: [] };

    const batch = plan.ops.slice(0, MAX_CATEGORY_OPS);
    const done: CategoryOp[] = [];
    const errors: string[] = [];
    const pushedIds: string[] = [];
    // Las altas van primero: así el orden de las demás ya cuenta con su lugar.
    const ordered = [...batch.filter((o) => o.kind === "category-create"), ...batch.filter((o) => o.kind !== "category-create")];
    for (const op of ordered) {
      try {
        if (op.kind === "category-create") {
          const created = await client.createCategory(op.body);
          await source.rekey(op.appId, created.id);
          pushedIds.push(created.id);
        } else if (op.kind === "category-update") {
          await client.putCategory(op.siteId, op.body);
          pushedIds.push(op.siteId);
        } else {
          await client.putProduct(op.siteId, op.body);
        }
        done.push(op);
      } catch (err) {
        errors.push(`${op.name}: ${opError(err)}`);
      }
    }
    if (pushedIds.length > 0) await source.markPushed(pushedIds, now().toISOString()).catch((err: unknown) => {
      console.error("[sitio-publish] categorías: no se pudo anotar la publicación", err instanceof Error ? err.message : err);
    });
    const pending = plan.ops.length - batch.length;
    if (errors.length > 0) return { status: "error", fields: categoriesSummary(done), pending, error: errors.slice(0, 3).join(" · ").slice(0, 200) };
    return { status: "publicado", fields: categoriesSummary(done), ...(pending > 0 ? { pending } : {}) };
  } catch (err) {
    return { status: "error", fields: [], error: opError(err) };
  }
}

/** Línea de la vista previa / del estado; null si no hay nada que decir. */
export function categoriesLine(result: CategoriesResult): string | null {
  if (result.status === "sin_cambios") return null;
  if (result.status === "error") return `Categorías y orden: ${result.error ?? "no se pudo publicar"}`;
  return `Categorías y orden: ${result.fields.join(", ")}`;
}
