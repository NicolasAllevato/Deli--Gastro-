import {
  parseFudoCategories,
  parseFudoModifierGroups,
  parseFudoModifiers,
  parseFudoProducts,
  planCatalogSync,
  planModifierSync,
  type ModifierSyncPlan,
  type CatalogPlan,
  type ExistingCategory,
  type ExistingProduct,
} from "./catalog.ts";
import { rest, type DbEnv } from "./db.ts";
import { listFudoCategories, listFudoModifierGroups, listFudoModifiers, listFudoProducts, type FudoEnv } from "./fudo.ts";
import { hmacHex } from "./signature.ts";

export interface CatalogSyncSummary {
  categoriesCreated: number;
  categoriesUpdated: number;
  productsCreated: number;
  productsUpdated: number;
  productsDeactivated: number;
  /** Desactivaciones frenadas por el guardarraíl (listado de Fudo sospechosamente corto). */
  deactivationBlocked: number;
  /** Grupos de modificadores (sabores) y opciones leídos de Fudo. */
  modifierGroups: number;
  modifierOptions: number;
  /** true = solo se calculó el plan (modo prueba): no se escribió nada en la base. */
  dryRun: boolean;
}

const MERGE = { prefer: "return=representation,resolution=merge-duplicates" };
const idList = (ids: string[]): string => ids.map((id) => encodeURIComponent(id)).join(",");
/** Ids en el filtro `in.(…)` de `rest`: 40 por pedido mantiene la sentencia corta. */
const ID_BATCH = 40;
// Insertar con merge por fudo_id: si el cron y el botón corren a la vez, la segunda escritura actualiza en vez de chocar con el unique.
const UPSERT_BY_FUDO_ID = "?on_conflict=fudo_id";
const chunk = <T,>(items: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

async function loadState(env: DbEnv): Promise<{ categories: ExistingCategory[]; products: ExistingProduct[] }> {
  const [categories, products] = await Promise.all([
    rest<ExistingCategory[]>(env, "categories?select=id,name,fudo_id"),
    rest<Array<Omit<ExistingProduct, "price"> & { price: number | string }>>(env, "products?select=id,name,fudo_id,price,is_active,category_id"),
  ]);
  return { categories, products: products.map((p) => ({ ...p, price: Number(p.price) })) };
}

/**
 * Aplica el plan: categorías primero (los productos las referencian), después productos, desactivados y mapeo.
 * Nunca escribe image_url, description, points_per_100, show_in_portal, sin_tacc ni solo_retiro: son del admin. Los productos nuevos
 * quedan ocultos en el portal por el DEFAULT 0 de show_in_portal (migración D1 0009) hasta que el admin los active.
 */
export async function applyPlan(env: DbEnv, plan: CatalogPlan, existing: ExistingProduct[]): Promise<void> {
  const stamp = new Date().toISOString();
  const fudoCols = { source: "fudo", fudo_synced_at: stamp };

  if (plan.categoryInserts.length) {
    await rest(env, `categories${UPSERT_BY_FUDO_ID}`, { method: "POST", headers: MERGE, body: JSON.stringify(plan.categoryInserts.map((c) => ({ ...c, ...fudoCols }))) });
  }
  if (plan.categoryUpdates.length) {
    await rest(env, "categories?on_conflict=id", { method: "POST", headers: MERGE, body: JSON.stringify(plan.categoryUpdates.map((c) => ({ ...c, ...fudoCols }))) });
  }

  const cats = await rest<Array<{ id: string; fudo_id: number | null }>>(env, "categories?fudo_id=not.is.null&select=id,fudo_id");
  const catId = new Map(cats.map((c) => [c.fudo_id as number, c.id]));
  const currentCategory = new Map(existing.map((p) => [p.id, p.category_id]));
  const resolve = (fudoCategoryId: number | null, fallback: string | null): string | null =>
    fudoCategoryId === null ? fallback : (catId.get(fudoCategoryId) ?? fallback);

  if (plan.productInserts.length) {
    const rows = plan.productInserts.map(({ category_fudo_id, ...p }) => ({ ...p, category_id: resolve(category_fudo_id, null), ...fudoCols }));
    await rest(env, `products${UPSERT_BY_FUDO_ID}`, { method: "POST", headers: MERGE, body: JSON.stringify(rows) });
  }
  if (plan.productUpdates.length) {
    // Filas con las mismas claves: el upsert rellena con DEFAULT las que falten y pisaría datos.
    const rows = plan.productUpdates.map(({ category_fudo_id, ...p }) => ({
      ...p,
      category_id: resolve(category_fudo_id, currentCategory.get(p.id) ?? null),
      ...fudoCols,
    }));
    await rest(env, "products?on_conflict=id", { method: "POST", headers: MERGE, body: JSON.stringify(rows) });
  }
  for (const ids of chunk(plan.deactivate, ID_BATCH)) {
    await rest(env, `products?id=in.(${idList(ids)})`, { method: "PATCH", headers: { prefer: "return=minimal" }, body: JSON.stringify({ is_active: false, fudo_synced_at: stamp }) });
  }

  // Auto-mapeo: cada producto vinculado queda en fudo_product_map, que es lo que lee el armado del pedido. Solo se escriben las filas nuevas o distintas.
  const [linked, mapped] = await Promise.all([
    rest<Array<{ id: string; fudo_id: number; name: string }>>(env, "products?fudo_id=not.is.null&select=id,fudo_id,name"),
    rest<Array<{ product_id: string; fudo_product_id: number; fudo_name: string | null }>>(env, "fudo_product_map?select=product_id,fudo_product_id,fudo_name"),
  ]);
  const current = new Map(mapped.map((m) => [m.product_id, m]));
  const mapRows = linked
    .map((p) => ({ product_id: p.id, fudo_product_id: p.fudo_id, fudo_name: p.name.slice(0, 120), updated_at: stamp }))
    .filter((row) => {
      const have = current.get(row.product_id);
      return !have || have.fudo_product_id !== row.fudo_product_id || (have.fudo_name ?? null) !== row.fudo_name;
    });
  if (mapRows.length) {
    await rest(env, "fudo_product_map?on_conflict=product_id", {
      method: "POST",
      headers: { prefer: "return=minimal,resolution=merge-duplicates" },
      body: JSON.stringify(mapRows),
    });
  }
}

const NO_MODIFIERS: ModifierSyncPlan = { groups: [], options: [], productGroups: [] };

type Keyed = Record<string, unknown>;
/** D1 devuelve las columnas booleanas como true/false y el plan las trae como 0/1. */
const plain = (value: unknown): unknown => (value === true ? 1 : value === false ? 0 : (value ?? null));
const differs = (a: Keyed, b: Keyed, keys: readonly string[]): boolean => keys.some((k) => plain(a[k]) !== plain(b[k]));
const GROUP_KEYS = ["name", "min_qty", "max_qty", "required", "kind"] as const;
const OPTION_KEYS = ["group_fudo_id", "product_fudo_id", "name", "price_cents", "position", "is_active"] as const;

/**
 * Refleja los grupos de modificadores en D1 comparando contra lo que ya hay: solo escribe grupos y opciones nuevos o
 * distintos, borra los que Fudo ya no lista y ajusta los vínculos producto-grupo que faltan o sobran. Una corrida sin
 * cambios no escribe nada. Una respuesta sin grupos no borra nada (es más probable un listado roto que un local sin sabores).
 */
export async function applyModifiers(env: DbEnv, plan: ModifierSyncPlan): Promise<void> {
  if (plan.groups.length === 0) return;
  const byFudoId = { prefer: "return=minimal,resolution=merge-duplicates" };
  const upsert = (table: string, rows: unknown[]) =>
    rest(env, `${table}${UPSERT_BY_FUDO_ID}`, { method: "POST", headers: byFudoId, body: JSON.stringify(rows) });
  const del = (path: string) => rest(env, path, { method: "DELETE", headers: { prefer: "return=minimal" } });
  const stamp = new Date().toISOString();
  const [haveGroups, haveOptions, haveLinks] = await Promise.all([
    rest<Array<Keyed & { fudo_id: number }>>(env, "fudo_modifier_groups?select=fudo_id,name,min_qty,max_qty,required,kind"),
    rest<Array<Keyed & { fudo_id: number }>>(env, "fudo_modifier_options?select=fudo_id,group_fudo_id,product_fudo_id,name,price_cents,position,is_active"),
    rest<Array<{ product_fudo_id: number; group_fudo_id: number }>>(env, "fudo_product_groups?select=product_fudo_id,group_fudo_id"),
  ]);
  const groupById = new Map(haveGroups.map((g) => [g.fudo_id, g]));
  const optionById = new Map(haveOptions.map((o) => [o.fudo_id, o]));

  const groupsToWrite = plan.groups.filter((g) => { const h = groupById.get(g.fudo_id); return !h || differs(h, g as unknown as Keyed, GROUP_KEYS); });
  const optionsToWrite = plan.options.filter((o) => { const h = optionById.get(o.fudo_id); return !h || differs(h, o as unknown as Keyed, OPTION_KEYS); });
  if (groupsToWrite.length) await upsert("fudo_modifier_groups", groupsToWrite.map((g) => ({ ...g, synced_at: stamp })));
  if (optionsToWrite.length) await upsert("fudo_modifier_options", optionsToWrite);

  // Lo que Fudo ya no lista se borra (opciones primero, por la clave foránea hacia el grupo).
  const keepGroups = new Set(plan.groups.map((g) => g.fudo_id));
  const keepOptions = new Set(plan.options.map((o) => o.fudo_id));
  // Sin opciones en la respuesta (con grupos sí) es más probable un listado roto que un local sin opciones: no se borran.
  if (plan.options.length === 0) {
    console.warn("[fudo.catalog] el plan trae grupos pero ninguna opción: no se borran opciones");
  } else {
    for (const ids of chunk(haveOptions.map((o) => o.fudo_id).filter((id) => !keepOptions.has(id)), ID_BATCH)) await del(`fudo_modifier_options?fudo_id=in.(${ids.join(",")})`);
  }
  for (const ids of chunk(haveGroups.map((g) => g.fudo_id).filter((id) => !keepGroups.has(id)), ID_BATCH)) await del(`fudo_modifier_groups?fudo_id=in.(${ids.join(",")})`);

  const linkKey = (l: { product_fudo_id: number; group_fudo_id: number }) => `${l.product_fudo_id}:${l.group_fudo_id}`;
  const wanted = new Set(plan.productGroups.map(linkKey));
  const had = new Set(haveLinks.map(linkKey));
  // Igual que con las opciones: sin vínculos en la respuesta no se borran los existentes.
  if (plan.productGroups.length === 0) {
    console.warn("[fudo.catalog] el plan trae grupos pero ningún vínculo producto-grupo: no se borran vínculos");
  } else {
    for (const l of haveLinks.filter((l) => !wanted.has(linkKey(l)) && keepGroups.has(l.group_fudo_id))) {
      await del(`fudo_product_groups?product_fudo_id=eq.${l.product_fudo_id}&group_fudo_id=eq.${l.group_fudo_id}`);
    }
  }
  for (const row of plan.productGroups.filter((l) => !had.has(linkKey(l)))) {
    await rest(env, "fudo_product_groups?on_conflict=product_fudo_id,group_fudo_id", { method: "POST", headers: byFudoId, body: JSON.stringify([row]) });
  }
}

/** Si un guardarraíl sigue frenado, se deja constancia una vez cada tanto (no cada 15 min). */
const BLOCKED_LOG_EVERY_MS = 6 * 3_600_000;
const DETAIL_MAX = 1800;

export interface SyncDetail {
  /** Qué cambió en cada producto actualizado (diagnóstico de reescrituras). */
  updated: string[];
  /** Productos cuya baja se frenó por el guardarraíl. */
  blocked: string[];
}

/** Detalle compacto para fudo_sync_runs.detail (JSON de a lo sumo DETAIL_MAX caracteres). */
export function buildDetail(updated: string[], blocked: string[]): string | null {
  if (updated.length === 0 && blocked.length === 0) return null;
  let detail: SyncDetail = { updated: updated.slice(0, 20), blocked: blocked.slice(0, 40) };
  while (JSON.stringify(detail).length > DETAIL_MAX && (detail.updated.length > 1 || detail.blocked.length > 1)) {
    detail = { updated: detail.updated.slice(0, Math.max(1, detail.updated.length - 2)), blocked: detail.blocked.slice(0, Math.max(1, detail.blocked.length - 4)) };
  }
  return JSON.stringify(detail).slice(0, DETAIL_MAX);
}

async function blockedAlreadyLogged(env: DbEnv): Promise<boolean> {
  const since = new Date(Date.now() - BLOCKED_LOG_EVERY_MS).toISOString();
  const rows = await rest<Array<{ id: string }>>(env, `fudo_sync_runs?kind=eq.catalog&blocked=gt.0&ran_at=gte.${encodeURIComponent(since)}&select=id&limit=1`);
  return rows.length > 0;
}

/** Sin cambios no se registra cada corrida (son una cada 15 min); pero una por día confirma que el cron sigue vivo. */
const HEARTBEAT_EVERY_MS = 24 * 3_600_000;

export async function catalogRunLoggedRecently(env: DbEnv): Promise<boolean> {
  const since = new Date(Date.now() - HEARTBEAT_EVERY_MS).toISOString();
  const rows = await rest<Array<{ id: string }>>(env, `fudo_sync_runs?kind=eq.catalog&ran_at=gte.${encodeURIComponent(since)}&select=id&limit=1`);
  return rows.length > 0;
}

async function logRun(env: DbEnv, summary: CatalogSyncSummary | null, error: string | null, detail: string | null = null): Promise<void> {
  try {
    await rest(env, "fudo_sync_runs", {
      method: "POST",
      headers: { prefer: "return=minimal" },
      body: JSON.stringify({
        ok: error === null,
        categories_created: summary?.categoriesCreated ?? 0,
        categories_updated: summary?.categoriesUpdated ?? 0,
        products_created: summary?.productsCreated ?? 0,
        products_updated: summary?.productsUpdated ?? 0,
        products_deactivated: summary?.productsDeactivated ?? 0,
        blocked: summary?.deactivationBlocked ?? 0,
        detail,
        error: error?.slice(0, 500) ?? null,
      }),
    });
  } catch {
    // La bitácora no debe cambiar el resultado de la sincronización.
  }
}

/** Los modificadores son un extra: si Fudo falla al listarlos, el catálogo se sincroniza igual. */
async function loadModifierPlan(env: FudoEnv, products: ReturnType<typeof parseFudoProducts>): Promise<ModifierSyncPlan> {
  try {
    const [rawGroups, rawModifiers] = await Promise.all([listFudoModifierGroups(env), listFudoModifiers(env)]);
    return planModifierSync({ groups: parseFudoModifierGroups(rawGroups), modifiers: parseFudoModifiers(rawModifiers), products });
  } catch (e) {
    console.warn("[fudo.catalog] modificadores no disponibles:", e instanceof Error ? e.message : String(e));
    return NO_MODIFIERS;
  }
}

async function applyModifiersSafely(env: DbEnv, plan: ModifierSyncPlan): Promise<void> {
  try {
    await applyModifiers(env, plan);
  } catch (e) {
    // Los modificadores son opcionales: si faltan las tablas (migración 0023) el catálogo igual se sincroniza.
    console.warn("[fudo.catalog] no se pudieron guardar los modificadores:", e instanceof Error ? e.message : String(e));
  }
}

/**
 * Trae el catálogo de Fudo y lo refleja en la app. Una segunda corrida sin cambios no escribe en el catálogo, el mapeo ni los modificadores.
 * Con `dryRun` calcula el plan y devuelve las cuentas sin tocar la base ni la bitácora.
 */
export async function syncCatalog(env: FudoEnv & DbEnv & { APP_URL?: string; FUDO_GATEWAY_SECRET?: string }, dryRun = false): Promise<CatalogSyncSummary> {
  try {
    const [rawProducts, rawCategories, state] = await Promise.all([listFudoProducts(env), listFudoCategories(env), loadState(env)]);
    const fudoProducts = parseFudoProducts(rawProducts);
    const plan = planCatalogSync({ fudoProducts, fudoCategories: parseFudoCategories(rawCategories), ...state });
    const modifiers = await loadModifierPlan(env, fudoProducts);
    if (!dryRun) {
      await applyPlan(env, plan, state.products);
      await applyModifiersSafely(env, modifiers);
    }
    const summary: CatalogSyncSummary = {
      categoriesCreated: plan.categoryInserts.length,
      categoriesUpdated: plan.categoryUpdates.length,
      productsCreated: plan.productInserts.length,
      productsUpdated: plan.productUpdates.length,
      productsDeactivated: plan.deactivate.length,
      deactivationBlocked: plan.deactivationBlocked,
      modifierGroups: modifiers.groups.length,
      modifierOptions: modifiers.options.length,
      dryRun,
    };
    if (plan.deactivationBlocked > 0) {
      console.warn(`[fudo.catalog] guardarraíl: Fudo devolvió un listado corto; no se desactivaron ${plan.deactivationBlocked} productos.`);
    }
    const changed = [summary.categoriesCreated, summary.categoriesUpdated, summary.productsCreated, summary.productsUpdated, summary.productsDeactivated].some((n) => n > 0);
    if (!dryRun) {
      const logBlocked = !changed && summary.deactivationBlocked > 0 && !(await blockedAlreadyLogged(env).catch(() => false));
      const heartbeat = !changed && !logBlocked && !(await catalogRunLoggedRecently(env).catch(() => true));
      if (changed || logBlocked || heartbeat) await logRun(env, summary, null, buildDetail(plan.updateDetails, plan.blockedNames));
      // Fudo manda: apenas cambia el catálogo se publica al sitio (sin esperar a la corrida de 15 min).
      if (changed) await notifyApp(env);
    }
    return summary;
  } catch (e) {
    if (!dryRun) await logRun(env, null, e instanceof Error ? e.message : String(e));
    throw e;
  }
}

/** Aviso del Worker a la app: el catálogo cambió. Firmado con FUDO_GATEWAY_SECRET (el mismo del webhook); no hace falta otro secreto. */
export const CATALOG_SYNCED_PATH = "/api/integrations/fudo/catalog-synced";

/** Nunca tira: espera la respuesta de la app hasta 8 s (el sync la aguarda); si falla se loguea y la corrida automática del sitio (15 min) lo recoge igual. */
export async function notifyApp(env: { APP_URL?: string; FUDO_GATEWAY_SECRET?: string }, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const base = (env.APP_URL ?? "").trim().replace(/\/+$/, "");
  if (!base || !env.FUDO_GATEWAY_SECRET) return false;
  try {
    const body = JSON.stringify({ event: "catalog-synced", at: new Date().toISOString() });
    const res = await fetchImpl(`${base}${CATALOG_SYNCED_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-gateway-signature": await hmacHex(body, env.FUDO_GATEWAY_SECRET) },
      body,
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) console.warn(`[fudo.catalog] la app respondió ${res.status} al aviso de catálogo sincronizado`);
    return res.ok;
  } catch (e) {
    console.warn("[fudo.catalog] no se pudo avisar a la app:", e instanceof Error ? e.message : String(e));
    return false;
  }
}
