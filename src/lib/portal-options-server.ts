import type { createAdminClient } from "@/utils/db/admin";
import { loadModifierCatalog, docenaConfigFrom, PromoOptionsUnavailable, PROMO_OPTIONS_UNAVAILABLE_MESSAGE } from "@/lib/order-options-server";
import { isFudoPromo } from "@/lib/promos-schedule";
import { buildProductOptions, type ProductOptions } from "@/lib/portal-options";

type Db = ReturnType<typeof createAdminClient>;

/**
 * Opciones a elegir de cada producto del portal (id de la app → grupos). Se lee con el cliente de servicio:
 * las tablas `fudo_*` son solo de staff y al navegador solo llega este recorte.
 */
export async function loadPortalProductOptions(
  db: Db,
  products: ReadonlyArray<{ id: string; fudo_id?: number | string | null; name?: string }>,
  config: Record<string, unknown>,
): Promise<Record<string, ProductOptions>> {
  const fudoIdOf = (p: { fudo_id?: number | string | null }): number | null => (p.fudo_id == null ? null : Number(p.fudo_id));
  const ids = [...new Set(products.flatMap((p) => (fudoIdOf(p) === null ? [] : [fudoIdOf(p) as number])))];
  if (ids.length === 0) return {};
  const docena = docenaConfigFrom(config);
  const skipPromoGroups = docena ? new Set([docena.docenaFudoId]) : undefined;
  let promoGroupsFailed = false;
  let catalog;
  try {
    catalog = await loadModifierCatalog(db, ids, { skipPromoGroups });
  } catch (err) {
    if (!(err instanceof PromoOptionsUnavailable)) throw err;
    console.error("[portal] opciones de promos", err.message.slice(0, 200));
    promoGroupsFailed = true;
    catalog = await loadModifierCatalog(db, ids, { skipPromoGroups, promoGroups: false });
  }
  const result: Record<string, ProductOptions> = {};
  for (const p of products) {
    const fudoId = fudoIdOf(p);
    const built = buildProductOptions(catalog, fudoId, {
      isDocena: docena !== null && fudoId === docena.docenaFudoId,
      units: docena?.docenaUnits ?? 0,
    });
    // Sin poder leer los grupos propios no se sabe qué elige cada promo: ninguna se puede pedir (el servidor tampoco la deja pasar).
    const isPromo = promoGroupsFailed && fudoId !== null && fudoId !== docena?.docenaFudoId && isFudoPromo({ name: p.name ?? "", category: null });
    if (isPromo) result[p.id] = { groups: built?.groups ?? [], requiredTotal: null, unavailable: PROMO_OPTIONS_UNAVAILABLE_MESSAGE };
    else if (built) result[p.id] = built;
  }
  return result;
}
