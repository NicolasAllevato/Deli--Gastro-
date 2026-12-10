import type { createAdminClient } from "@/utils/db/admin";
import { loadModifierCatalog, docenaConfigFrom } from "@/lib/order-options-server";
import { buildProductOptions, type ProductOptions } from "@/lib/portal-options";

type Db = ReturnType<typeof createAdminClient>;

/**
 * Opciones a elegir de cada producto del portal (id de la app → grupos). Se lee con el cliente de servicio:
 * las tablas `fudo_*` son solo de staff y al navegador solo llega este recorte.
 */
export async function loadPortalProductOptions(
  db: Db,
  products: ReadonlyArray<{ id: string; fudo_id?: number | string | null }>,
  config: Record<string, unknown>,
): Promise<Record<string, ProductOptions>> {
  const fudoIdOf = (p: { fudo_id?: number | string | null }): number | null => (p.fudo_id == null ? null : Number(p.fudo_id));
  const ids = [...new Set(products.flatMap((p) => (fudoIdOf(p) === null ? [] : [fudoIdOf(p) as number])))];
  if (ids.length === 0) return {};
  const catalog = await loadModifierCatalog(db, ids);
  const docena = docenaConfigFrom(config);
  const result: Record<string, ProductOptions> = {};
  for (const p of products) {
    const fudoId = fudoIdOf(p);
    const built = buildProductOptions(catalog, fudoId, {
      isDocena: docena !== null && fudoId === docena.docenaFudoId,
      units: docena?.docenaUnits ?? 0,
    });
    if (built) result[p.id] = built;
  }
  return result;
}
