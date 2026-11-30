/**
 * Productos del sitio editables desde la app: «Traer del sitio» y cierre de cada publicación.
 * La construcción del PUT vive en publish-plan.ts (una sola por producto); las reglas, en products-model.ts.
 */
import type { ImportedProduct, ImportResult, ProductsSource } from "../data/site-products.ts";
import { GambetaError, type GambetaClient } from "./client.ts";
import { editFromSite, isNewId, resolveNewIds, type EditProduct } from "./products-model.ts";
import type { SiteCategory } from "./schemas.ts";

export type { ProductsSource };

/** Productos del catálogo del sitio (también los ocultos), en su orden, listos para guardar como copia local. */
export function importedFromCatalog(catalog: readonly SiteCategory[]): ImportedProduct[] {
  return catalog.flatMap((c) => c.products.map((p, i) => ({ ...editFromSite(p, c.id), sortOrder: p.sort_order ?? i })));
}

export interface ProductsImportSink {
  importAll(products: readonly ImportedProduct[], force: boolean): Promise<ImportResult>;
}

/** «Traer del sitio»: sin `force`, las filas con cambios sin publicar se conservan. */
export async function importProductsFromSite(client: GambetaClient, sink: ProductsImportSink, force = false): Promise<ImportResult> {
  return sink.importAll(importedFromCatalog(await client.getCatalog()), force);
}

/**
 * Tras publicar un producto con ids `new:x`: busca en el sitio los ids reales y los anota en la copia local (si no se
 * pueden asegurar, la copia se reemplaza por lo que tiene el sitio: nunca queda un `new:x` que duplicaría en la próxima corrida).
 */
export async function settleNewIds(client: GambetaClient, source: ProductsSource, siteId: string): Promise<void> {
  const catalog = await client.getCatalog();
  const category = catalog.find((c) => c.products.some((p) => p.id === siteId));
  const site = category?.products.find((p) => p.id === siteId);
  const local = (await source.read()).find((p) => p.siteId === siteId);
  if (!category || !site || !local) return;
  const ids = resolveNewIds(local, site);
  if (ids) await source.rekey(siteId, ids);
  else await source.replaceOne(editFromSite(site, category.id));
}

export const hasNewIds = (p: Pick<EditProduct, "variants" | "prices">): boolean => p.variants.some((v) => isNewId(v.id)) || p.prices.some((x) => isNewId(x.id));

export function productsErrorMessage(err: unknown): string {
  return (err instanceof GambetaError ? err.message : "Error inesperado.").slice(0, 200);
}
