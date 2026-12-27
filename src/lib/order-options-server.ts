import type { createAdminClient } from "@/utils/db/admin";
import { buildPackContext, type PackContext } from "@/lib/agent/empanadas";
import {
  buildModifierCatalog,
  EMPTY_CATALOG,
  type ModifierCatalog,
  type ModifierGroupRow,
  type ModifierOptionRow,
  type ProductGroupRow,
} from "@/lib/order-options";
import { overlayPromoGroups, type EligibleProduct, type PromoGroupRow, type PromoItemRow } from "@/lib/promo-options";

type Db = ReturnType<typeof createAdminClient>;

export interface DocenaConfig {
  docenaFudoId: number;
  docenaUnits: number;
  gustosMap: Record<string, number>;
}

function asNumber(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v.trim()) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

/** La config de la docena sale de `global_config` (JSON ya parseado o texto). `null` si falta algo. */
export function docenaConfigFrom(config: Record<string, unknown>): DocenaConfig | null {
  const docenaFudoId = asNumber(config.docena_fudo_id);
  const docenaUnits = asNumber(config.docena_unidades);
  let map: unknown = config.empanada_gustos_map;
  if (typeof map === "string") {
    try {
      map = JSON.parse(map);
    } catch {
      map = null;
    }
  }
  if (docenaFudoId === null || docenaUnits === null || typeof map !== "object" || map === null || Array.isArray(map)) return null;
  const gustosMap: Record<string, number> = {};
  for (const [k, v] of Object.entries(map as Record<string, unknown>)) {
    const n = asNumber(v);
    if (n !== null) gustosMap[k] = n;
  }
  return { docenaFudoId, docenaUnits, gustosMap };
}

// D1 acepta como máximo 100 parámetros por consulta: un `.in()` más largo falla y el catálogo quedaba vacío.
const IN_CHUNK = 90;

async function selectIn<T>(ids: readonly number[], query: (chunk: number[]) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[] | null> {
  const rows: T[] = [];
  for (let i = 0; i < ids.length; i += IN_CHUNK) {
    const { data, error } = await query(ids.slice(i, i + IN_CHUNK));
    if (error) return null;
    rows.push(...((data ?? []) as T[]));
  }
  return rows;
}

/** Con `strict` una lectura fallida lanza; sin él devuelve null y se sigue sin esas filas. */
async function readIn<T>(strict: boolean, ids: readonly number[], query: Parameters<typeof selectIn>[1]): Promise<T[] | null> {
  const rows = await selectIn<T>(ids, query);
  if (rows === null && strict) throw new Error("No se pudieron leer los modificadores de Fudo.");
  return rows;
}

async function loadFudoCatalog(db: Db, productFudoIds: readonly number[], strict: boolean): Promise<ModifierCatalog> {
  const productGroups = await readIn<ProductGroupRow>(strict, productFudoIds, (chunk) =>
    db.from("fudo_product_groups").select("product_fudo_id, group_fudo_id").in("product_fudo_id", chunk),
  );
  if (!productGroups || productGroups.length === 0) return EMPTY_CATALOG;
  const groupIds = [...new Set(productGroups.map((r) => r.group_fudo_id))];
  const [groups, options] = await Promise.all([
    readIn<ModifierGroupRow>(strict, groupIds, (chunk) => db.from("fudo_modifier_groups").select("fudo_id, name, min_qty, max_qty").in("fudo_id", chunk)),
    readIn<ModifierOptionRow>(strict, groupIds, (chunk) =>
      db.from("fudo_modifier_options").select("fudo_id, group_fudo_id, product_fudo_id, name, price_cents, position, is_active").in("group_fudo_id", chunk),
    ),
  ]);
  return buildModifierCatalog({ groups: groups ?? [], options: options ?? [], productGroups });
}

/**
 * Productos de Fudo que se pueden elegir dentro de una promo: unión sin repetidos de `products` activos con `fudo_id` y de
 * `fudo_modifier_options` activas (los gustos de empanada y varias latas existen solo ahí). El nombre siempre es el de Fudo.
 * `ids` null = todos (catálogo del admin).
 */
export async function loadEligibleProducts(db: Db, ids: readonly number[] | null, strict = false): Promise<Map<number, EligibleProduct>> {
  type P = { id: string; fudo_id: number | null; name: string; is_active?: boolean | number | null };
  type O = { product_fudo_id: number; name: string; is_active?: boolean | number | null };
  const live = (v: boolean | number | null | undefined): boolean => v !== false && v !== 0;
  const [products, options] =
    ids === null
      ? await Promise.all([
          db.from("products").select("id, fudo_id, name, is_active").limit(5000),
          db.from("fudo_modifier_options").select("product_fudo_id, name, is_active").limit(5000),
        ]).then(([p, o]) => [(p.data ?? []) as P[], (o.data ?? []) as O[]] as const)
      : await Promise.all([
          readIn<P>(strict, ids, (chunk) => db.from("products").select("id, fudo_id, name, is_active").in("fudo_id", chunk)),
          readIn<O>(strict, ids, (chunk) => db.from("fudo_modifier_options").select("product_fudo_id, name, is_active").in("product_fudo_id", chunk)),
        ]).then(([p, o]) => [p ?? [], o ?? []] as const);
  const out = new Map<number, EligibleProduct>();
  for (const o of options) {
    const id = Number(o.product_fudo_id);
    const hit = out.get(id);
    if (!hit || (!hit.active && live(o.is_active))) out.set(id, { fudo_id: id, name: o.name, active: live(o.is_active), app_product_id: hit?.app_product_id ?? null });
  }
  for (const p of products) {
    if (p.fudo_id == null) continue;
    const id = Number(p.fudo_id);
    const hit = out.get(id);
    // El producto de la app manda sobre la opción (mismo nombre de Fudo, y de ahí sale el id para los reportes); inactivo solo si ninguno está activo.
    out.set(id, { fudo_id: id, name: p.name, active: live(p.is_active) || (hit?.active ?? false), app_product_id: p.id });
  }
  return out;
}

/** No se pudieron leer los grupos propios de las promos (no es «la tabla no existe»): ninguna promo se puede pedir hasta que se lea bien. */
export class PromoOptionsUnavailable extends Error {}
export const PROMO_OPTIONS_UNAVAILABLE = "options_unavailable";
export const PROMO_OPTIONS_UNAVAILABLE_MESSAGE = "No pudimos cargar las opciones de las promos. Probá de nuevo en unos minutos.";

const isMissingTable = (message: string): boolean => /no such table|does not exist/i.test(message);

/** `null` = sin grupos propios (o la migración 0053 todavía no está aplicada). Cualquier otro error de lectura lanza `PromoOptionsUnavailable`. */
async function loadPromoGroups(db: Db, promoFudoIds: readonly number[]): Promise<{ groups: PromoGroupRow[]; items: PromoItemRow[] } | null> {
  const groups: PromoGroupRow[] = [];
  for (let i = 0; i < promoFudoIds.length; i += IN_CHUNK) {
    const { data, error } = await db.from("promo_option_groups").select("id, product_fudo_id, name, quantity, position").in("product_fudo_id", promoFudoIds.slice(i, i + IN_CHUNK));
    if (error) {
      if (isMissingTable(error.message)) return null;
      throw new PromoOptionsUnavailable(error.message);
    }
    groups.push(...((data ?? []) as PromoGroupRow[]));
  }
  if (groups.length === 0) return null;
  const items: PromoItemRow[] = [];
  const groupIds = groups.map((g) => g.id);
  for (let i = 0; i < groupIds.length; i += IN_CHUNK) {
    const { data, error } = await db.from("promo_option_items").select("id, group_id, product_fudo_id, position").in("group_id", groupIds.slice(i, i + IN_CHUNK));
    if (error) throw new PromoOptionsUnavailable(error.message);
    items.push(...((data ?? []) as PromoItemRow[]));
  }
  return { groups, items };
}

export interface CatalogOptions {
  /** Productos que nunca se reemplazan (la docena). */
  skipPromoGroups?: ReadonlySet<number>;
  /** false = no leer los grupos propios (el llamador ya sabe que fallaron y marca las promos como no disponibles). */
  promoGroups?: boolean;
  /** true = un error al leer los modificadores de Fudo lanza, para quien no puede tomarlo por «sin modificadores». */
  strict?: boolean;
}

/**
 * Catálogo de modificadores de los productos dados (por id Fudo), con los grupos propios de cada promo (admin) por encima
 * de los de Fudo. Sin los grupos propios porque la tabla no existe (0053 sin aplicar) rige lo de Fudo; con cualquier otro
 * error de lectura lanza `PromoOptionsUnavailable`, para que una promo nunca se pueda pedir sin elegir. Un error de lectura
 * de los modificadores de Fudo cuenta como "sin modificadores", salvo con `strict`.
 */
export async function loadModifierCatalog(db: Db, productFudoIds: readonly number[], options: CatalogOptions = {}): Promise<ModifierCatalog> {
  if (productFudoIds.length === 0) return EMPTY_CATALOG;
  const strict = options.strict === true;
  const native = await loadFudoCatalog(db, productFudoIds, strict);
  if (options.promoGroups === false) return native;
  const custom = await loadPromoGroups(db, productFudoIds);
  if (!custom) return native;
  const eligible = await loadEligibleProducts(db, [...new Set(custom.items.map((i) => i.product_fudo_id))], strict);
  return overlayPromoGroups(native, { ...custom, eligible, skip: options.skipPromoGroups });
}

/**
 * Contexto para empaquetar empanadas sueltas en docenas. `null` si no hay config, si el pedido no trae ninguna
 * suelta o si falta el producto docena en `products` (entonces no se empaqueta).
 */
export async function loadPackContext(
  db: Db,
  config: Record<string, unknown>,
  orderProducts: ReadonlyArray<{ id: string; fudo_id?: number | null }>,
): Promise<PackContext | null> {
  const cfg = docenaConfigFrom(config);
  if (!cfg) return null;
  const looseIds = new Set(Object.keys(cfg.gustosMap));
  if (!orderProducts.some((p) => p.fudo_id != null && looseIds.has(String(p.fudo_id)))) return null;

  const { data: products } = await db.from("products").select("id, fudo_id, is_active").in("fudo_id", [cfg.docenaFudoId, ...looseIds.values()].map(Number));
  const rows = ((products ?? []) as Array<{ id: string; fudo_id: number | null; is_active?: boolean | number | null }>).map((p) => ({ id: p.id, fudo_id: p.fudo_id === null ? null : Number(p.fudo_id), is_active: p.is_active }));
  const catalog = await loadModifierCatalog(db, [cfg.docenaFudoId]);
  const groupIds = catalog.groupsByProduct.get(cfg.docenaFudoId) ?? [];
  const docenaOptions = [...catalog.options.values()].filter((o) => groupIds.includes(o.group_fudo_id));
  return buildPackContext({ ...cfg, products: rows, docenaOptions });
}
