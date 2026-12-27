/**
 * Ejecutor de la publicación al sitio web: lee la app (store) y el sitio (GET), arma el plan y lo ejecuta en serie.
 * Todo es inyectable (cliente, store, fetch, reloj) para probarlo sin red. Un error en un ítem no corta el resto.
 */
import type { PublishLink, PublishStore, PublishTrigger, PushResult } from "../data/site-publish.ts";
import { businessLine, previewBusiness, publishBusiness, type BusinessResult, type BusinessSource } from "./business.ts";
import { categoriesLine, previewCategories, publishCategories, type CategoriesResult, type CategoriesSource } from "./categories.ts";
import { GambetaError, type GambetaClient } from "./client.ts";
import { downloadAppPhoto, PhotoError } from "./photos.ts";
import { settleNewIds } from "./products.ts";
import type { ProductsSource } from "../data/site-products.ts";
import type { EditProduct } from "./products-model.ts";
import type { PromoSchedule } from "../promos-schedule.ts";
import type { SiteChoice } from "./promo-choices.ts";
import { planPublish, planLines, unownedPriceWarnings, type PublishOp, type PublishPlan } from "./publish-plan.ts";
import { previewTexts, publishTexts, textsLine, type TextsResult, type TextsSource } from "./texts.ts";
import { previewPromos, promosLine, publishPromos, type PromosResult } from "./promos.ts";
import type { PromosSource } from "../data/site-promos.ts";
import type { SiteCategory, SitePromotion } from "./schemas.ts";

export const MAX_OPS_PER_RUN = 60;
/** Una corrida sin terminar de hace menos de esto se considera en curso. */
export const OVERLAP_WINDOW_MS = 5 * 60_000;
const MAX_ERROR_LENGTH = 200;
const MAX_ERRORS_IN_SUMMARY = 5;

export interface PublishDeps {
  store: PublishStore;
  client: GambetaClient;
  /** Para descargar la foto de nuestro bucket. */
  fetchImpl?: typeof fetch;
  now?: () => Date;
  newId?: () => string;
  /** `R2_PUBLIC_BASE_URL`: solo se mandan fotos de ese host. */
  publicBaseUrl: string | null | undefined;
  maxOps?: number;
  /** Fuente de los «Datos del local»; sin ella no se publican. */
  business?: BusinessSource;
  /** Fuente de «Textos y logo»; sin ella no se publican. */
  texts?: TextsSource;
  /** Fuente de «Categorías y orden de la carta»; sin ella no se publican. */
  categories?: CategoriesSource;
  /** Fuente de «Promos del sitio»; sin ella (o con la tabla vacía) no se publican. */
  promos?: PromosSource;
  /** Fuente de «Productos del sitio» (nombre, variantes y precios); sin ella (o con la tabla vacía) no se edita nada. */
  products?: ProductsSource;
  /** Programación de promos (Admin → Promos); sin ella no se publica la disponibilidad de las promos vinculadas. */
  promoSchedule?: () => Promise<PromoSchedule>;
  /** Elecciones de cada promo vinculada (por id de la app); sin ella no se publican. */
  promoChoices?: () => Promise<ReadonlyMap<string, SiteChoice[] | null>>;
}

export interface PublishOptions {
  trigger: PublishTrigger;
  onlyAppProductIds?: readonly string[];
  /** Solo estos productos del sitio (y nada más: ni local, ni textos, ni promos). */
  onlySiteIds?: readonly string[];
  /** Productos del sitio cuyas bajas de variantes/precios el usuario confirmó. Sin esto, NUNCA se elimina. */
  confirmDeletes?: readonly string[];
  /** Un admin confirmó aplicar las bajas que el tope de desactivaciones había frenado (solo esa corrida). */
  allowMassDeactivation?: boolean;
}

/** Cuántas bajas frenadas se guardan en el resumen de la corrida (el resumen se corta a 4000 caracteres). */
const MAX_BLOCKED_IN_SUMMARY = 25;

export type PublishOutcome =
  | { status: "sin_clave" | "ocupado" | "sin_vinculos" }
  | { status: "ok" | "con_errores" | "error"; runId: string; summary: PublishSummary };

export interface PublishSummary {
  ops: number;
  ok: number;
  errors: number;
  /** Operaciones que quedaron para la próxima corrida por el tope. */
  pending: number;
  warnings: string[];
  errorList: Array<{ name: string; message: string }>;
  failure?: string;
  /** Resultado de los datos del local (corridas completas). */
  business?: BusinessResult;
  /** Resultado de los textos y el logo (corridas completas). */
  texts?: TextsResult;
  /** Resultado de las categorías y el orden de la carta (corridas completas). */
  categories?: CategoriesResult;
  /** Resultado de las promos del sitio (corridas completas). */
  promos?: PromosResult;
  /** Bajas frenadas por el tope de desactivaciones: `blockedCount` en total, los primeros nombres en `blocked`. */
  blockedCount?: number;
  blocked?: Array<{ name: string; kind: "product" | "promotion" }>;
  /** Productos editados desde la app y bajas que esperan confirmación. */
  products?: { edited: number; removed: number; pendingRemovals: string[] };
}

/** Mensaje corto y sin datos sensibles (los errores del cliente ya vienen sin la clave). */
export function shortError(err: unknown): string {
  const raw =
    err instanceof GambetaError || err instanceof PhotoError ? err.message : err instanceof Error ? "Error inesperado." : "Error inesperado.";
  return raw.slice(0, MAX_ERROR_LENGTH);
}

function extensionFor(contentType: string): string {
  return contentType === "image/png" ? "png" : contentType === "image/webp" ? "webp" : "jpg";
}

/** Descarga la foto de la app y la sube al sitio (`POST /media`). Devuelve la URL del sitio. */
export async function uploadAppPhoto(
  deps: Pick<PublishDeps, "client" | "fetchImpl" | "publicBaseUrl">,
  sourceUrl: string,
  folder: "products" | "promos",
): Promise<string> {
  const photo = await downloadAppPhoto(sourceUrl, deps.publicBaseUrl, deps.fetchImpl);
  const uploaded = await deps.client.uploadMedia(
    { bytes: photo.bytes, contentType: photo.contentType, filename: `foto.${extensionFor(photo.contentType)}` },
    folder,
  );
  return uploaded.url;
}

async function loadState(
  deps: PublishDeps,
  opts: Omit<PublishOptions, "trigger">,
): Promise<{ plan: PublishPlan; links: PublishLink[]; catalog: SiteCategory[]; edits: EditProduct[] }> {
  const [appProducts, links, catalog, promotions, edits, promoSchedule, promoChoices] = await Promise.all([
    deps.store.listAppProducts(),
    deps.store.listLinks(),
    deps.client.getCatalog(),
    deps.client.getPromotions(),
    deps.products ? deps.products.read() : Promise.resolve<EditProduct[]>([]),
    deps.promoSchedule ? deps.promoSchedule().catch((err: unknown) => {
      console.error("[sitio-publish] no se pudo leer la programación de promos", err instanceof Error ? err.message : err);
      return undefined;
    }) : Promise.resolve(undefined),
    deps.promoChoices ? deps.promoChoices().catch((err: unknown) => {
      console.error("[sitio-publish] no se pudieron leer las elecciones de las promos", err instanceof Error ? err.message : err);
      return undefined;
    }) : Promise.resolve(undefined),
  ]);
  const plan = planPublish({
    appProducts, links, catalog, promotions, edits, promoSchedule, promoChoices,
    onlyAppProductIds: opts.onlyAppProductIds, onlySiteIds: opts.onlySiteIds, confirmDeletes: opts.confirmDeletes,
    allowMassDeactivation: opts.allowMassDeactivation,
  });
  return { plan, links, catalog, edits };
}

export interface ProductEditPreview {
  siteId: string;
  name: string;
  /** Altas y cambios que se publicarían. */
  lines: string[];
  /** Bajas de variantes/precios que esperan confirmación. */
  removals: string[];
}

/** Qué se publicaría de la edición de productos (sin ejecutar nada). Sin copias locales no lee el sitio. */
export async function previewProducts(deps: PublishDeps): Promise<ProductEditPreview[]> {
  if (!deps.products || (await deps.products.read()).length === 0) return [];
  const { plan } = await loadState(deps, {});
  const byId = new Map<string, ProductEditPreview>();
  for (const op of plan.ops) {
    if (op.edit) byId.set(op.siteId, { siteId: op.siteId, name: op.siteName, lines: op.edit.lines, removals: [] });
  }
  for (const p of plan.pendingRemovals) byId.set(p.siteId, { siteId: p.siteId, name: p.name, lines: byId.get(p.siteId)?.lines ?? [], removals: p.items });
  return [...byId.values()];
}

/** Vista previa: el plan sin ejecutarlo. */
export async function previewPublish(
  deps: PublishDeps,
): Promise<PublishPlan & { lines: string[]; business: BusinessResult | null; texts: TextsResult | null; categories: CategoriesResult | null; promos: PromosResult | null }> {
  const { plan: basePlan, links, catalog } = await loadState(deps, {});
  const plan: PublishPlan = { ...basePlan, warnings: [...basePlan.warnings, ...unownedPriceWarnings({ catalog, links })] };
  const business = deps.business ? await previewBusiness(deps.client, deps.business) : null;
  const texts = deps.texts ? await previewTexts(deps.client, deps.texts, { fetchImpl: deps.fetchImpl, publicBaseUrl: deps.publicBaseUrl }) : null;
  const promos = deps.promos ? await previewPromos(deps.client, deps.promos, { publicBaseUrl: deps.publicBaseUrl }, promoSiteIds(links)) : null;
  const categories = deps.categories ? await previewCategories(deps.client, deps.categories) : null;
  const extra = [business ? businessLine(business) : null, texts ? textsLine(texts) : null, categories ? categoriesLine(categories) : null, promos ? promosLine(promos) : null].filter(
    (l): l is string => l !== null,
  );
  return { ...plan, lines: [...planLines(plan), ...extra], business, texts, categories, promos };
}

/** Solo los datos del local (al guardarlos en la app). */
export async function runPublishBusiness(deps: PublishDeps): Promise<BusinessResult | { status: "sin_clave" }> {
  if (!deps.client.hasKey) return { status: "sin_clave" };
  if (!deps.business) return { status: "sin_cambios", fields: [] };
  return publishBusiness(deps.client, deps.business);
}

/** Solo los textos y el logo (al guardarlos en la app). */
export async function runPublishTexts(deps: PublishDeps): Promise<TextsResult | { status: "sin_clave" }> {
  if (!deps.client.hasKey) return { status: "sin_clave" };
  if (!deps.texts) return { status: "sin_cambios", fields: [] };
  return publishTexts(deps.client, deps.texts, { fetchImpl: deps.fetchImpl, publicBaseUrl: deps.publicBaseUrl });
}

/** Solo las categorías y el orden de la carta (al guardarlos en la app). */
export async function runPublishCategories(deps: PublishDeps): Promise<CategoriesResult | { status: "sin_clave" }> {
  if (!deps.client.hasKey) return { status: "sin_clave" };
  if (!deps.categories) return { status: "sin_cambios", fields: [] };
  return publishCategories(deps.client, deps.categories, deps.now);
}

/** Ids de promos del sitio vinculadas a un producto de la app (su precio, estado y foto salen del producto). */
const promoSiteIds = (links: readonly PublishLink[]): Set<string> => new Set(links.filter((l) => l.kind === "promotion").map((l) => l.siteId));

interface OpResult {
  pushes: PushResult[];
  error: string | null;
}

/** Cierra la edición de un producto: ids reales de lo nuevo, marca de publicado o el error. Nunca lanza. */
async function finishEdit(deps: PublishDeps, op: PublishOp, error: string | null, nowIso: string): Promise<void> {
  const products = deps.products;
  if (!products || !op.edit) return;
  try {
    if (error) {
      await products.recordPush(op.siteId, { pushedAt: null, error, clean: false });
      return;
    }
    if (op.edit.newVariantIds.length > 0 || op.edit.newPriceIds.length > 0) await settleNewIds(deps.client, products, op.siteId);
    await products.recordPush(op.siteId, { pushedAt: nowIso, error: null, clean: !op.edit.blocked });
  } catch (err) {
    console.error("[sitio-publish] producto: no se pudo guardar el resultado", err instanceof Error ? err.message : err);
  }
}

async function executeOp(deps: PublishDeps, op: PublishOp, nowIso: string): Promise<OpResult> {
  const result = await pushOp(deps, op, nowIso);
  await finishEdit(deps, op, result.error, nowIso);
  return result;
}

async function pushOp(deps: PublishDeps, op: PublishOp, nowIso: string): Promise<OpResult> {
  const body: Record<string, unknown> = { ...op.body };
  let photoError: string | null = null;
  let uploadedFrom: string | undefined;
  if (op.photo) {
    try {
      body.image_url = await uploadAppPhoto(deps, op.photo.sourceUrl, op.photo.folder);
      uploadedFrom = op.photo.sourceUrl;
    } catch (err) {
      photoError = `Foto: ${shortError(err)}`;
    }
  }
  const finish = (error: string | null, pushed: boolean): OpResult => ({
    error,
    pushes: op.appProductIds.map((id) => ({
      appProductId: id,
      pushedAt: pushed ? nowIso : null,
      error,
      ...(pushed && uploadedFrom && op.photo?.appProductIds.includes(id) ? { pushedImageUrl: uploadedFrom } : {}),
    })),
  });
  if (Object.keys(body).length === 0) return finish(photoError, false);
  try {
    if (op.kind === "product") await deps.client.putProduct(op.siteId, body);
    else await deps.client.putPromotion(op.siteId, body);
  } catch (err) {
    return finish(shortError(err), false);
  }
  return finish(photoError, true);
}

/** Corrida sin efecto: ok, sin operaciones, sin publicaciones secundarias, sin errores ni pendientes ni avisos de edición. */
export function isIdleRun(status: string, s: PublishSummary): boolean {
  return status === "ok" && s.ops === 0 && s.ok === 0 && s.errors === 0 && s.pending === 0 && !s.products && !s.failure;
}

export async function runPublish(deps: PublishDeps, opts: PublishOptions): Promise<PublishOutcome> {
  if (!deps.client.hasKey) return { status: "sin_clave" };
  const now = deps.now ?? (() => new Date());
  const { store } = deps;
  if (await store.hasRunningSince(new Date(now().getTime() - OVERLAP_WINDOW_MS).toISOString())) return { status: "ocupado" };
  const partial = !!opts.onlyAppProductIds || !!opts.onlySiteIds;
  if (opts.onlyAppProductIds) {
    const mine = new Set(opts.onlyAppProductIds);
    if (!(await store.listLinks()).some((l) => mine.has(l.appProductId))) return { status: "sin_vinculos" };
  }

  const runId = (deps.newId ?? (() => crypto.randomUUID()))();
  await store.startRun(runId, opts.trigger, now().toISOString());
  const summary: PublishSummary = { ops: 0, ok: 0, errors: 0, pending: 0, warnings: [], errorList: [] };
  try {
    const { plan, links, edits } = await loadState(deps, opts);
    const limit = deps.maxOps ?? MAX_OPS_PER_RUN;
    const batch = plan.ops.slice(0, limit);
    summary.ops = batch.length;
    summary.pending = plan.ops.length - batch.length;
    summary.warnings = plan.warnings;
    if (plan.blocked.length > 0) {
      summary.blockedCount = plan.blocked.length;
      summary.blocked = plan.blocked.slice(0, MAX_BLOCKED_IN_SUMMARY).map((b) => ({ name: b.name.slice(0, 50), kind: b.kind }));
    }

    const touched = new Set<string>();
    let edited = 0;
    let removed = 0;
    for (const op of batch) {
      op.appProductIds.forEach((id) => touched.add(id));
      const result = await executeOp(deps, op, now().toISOString());
      try {
        await store.recordPushes(result.pushes);
      } catch (err) {
        console.error("[sitio-publish] no se pudo guardar el resultado", err instanceof Error ? err.message : err);
      }
      if (result.error) {
        summary.errors++;
        if (summary.errorList.length < MAX_ERRORS_IN_SUMMARY) summary.errorList.push({ name: op.siteName, message: result.error });
      } else {
        summary.ok++;
        if (op.edit) {
          edited++;
          if (op.edit.removalsApplied) removed += op.edit.removals.length;
        }
      }
    }
    const pendingRemovals = plan.pendingRemovals.map((p) => `${p.name}: ${p.items.join("; ")}`);
    if (edited > 0 || pendingRemovals.length > 0) summary.products = { edited, removed, pendingRemovals };
    // Copias locales que ya coinciden con el sitio (sin cambios ni bajas pendientes) dejan de figurar como «sin publicar».
    if (!partial && summary.pending === 0 && deps.products) {
      const withOp = new Set(plan.ops.map((o) => o.siteId));
      const waiting = new Set(plan.pendingRemovals.map((p) => p.siteId));
      const clean = edits.map((e) => e.siteId).filter((id) => !withOp.has(id) && !waiting.has(id));
      await deps.products.markClean(clean, now().toISOString()).catch((err: unknown) => {
        console.error("[sitio-publish] productos: no se pudo marcar al día", err instanceof Error ? err.message : err);
      });
    }
    // Datos del local: en las corridas completas (no en las de un solo producto).
    if (!partial && deps.business) {
      const business = await publishBusiness(deps.client, deps.business);
      summary.business = business;
      if (business.status === "error") {
        summary.errors++;
        if (summary.errorList.length < MAX_ERRORS_IN_SUMMARY) summary.errorList.push({ name: "Datos del local", message: business.error ?? "No se pudo publicar." });
      } else if (business.status === "publicado") {
        summary.ok++;
      }
    }
    // Textos y logo: también en las corridas completas, solo lo que la app tiene cargado y difiere del sitio.
    if (!partial && deps.texts) {
      const texts = await publishTexts(deps.client, deps.texts, { fetchImpl: deps.fetchImpl, publicBaseUrl: deps.publicBaseUrl });
      summary.texts = texts;
      if (texts.status === "error") {
        summary.errors++;
        if (summary.errorList.length < MAX_ERRORS_IN_SUMMARY) summary.errorList.push({ name: "Textos y logo", message: texts.error ?? "No se pudo publicar." });
      } else if (texts.status === "publicado") {
        summary.ok++;
      }
    }
    // Categorías y orden de la carta: también en las corridas completas; con las tablas vacías no hace nada.
    if (!partial && deps.categories) {
      const categories = await publishCategories(deps.client, deps.categories, now);
      summary.categories = categories;
      if (categories.status === "error") {
        summary.errors++;
        if (summary.errorList.length < MAX_ERRORS_IN_SUMMARY) summary.errorList.push({ name: "Categorías y orden", message: categories.error ?? "No se pudo publicar." });
      } else if (categories.status === "publicado") {
        summary.ok++;
      }
    }
    // Promos del sitio: solo lo que la app tiene cargado (tabla vacía = no se toca el sitio) y difiere del sitio.
    if (!partial && deps.promos) {
      const promos = await publishPromos(deps.client, deps.promos, { fetchImpl: deps.fetchImpl, publicBaseUrl: deps.publicBaseUrl, now }, promoSiteIds(links));
      summary.promos = promos;
      if (promos.status === "error") {
        summary.errors++;
        if (summary.errorList.length < MAX_ERRORS_IN_SUMMARY) summary.errorList.push({ name: "Promos", message: promos.error ?? "No se pudo publicar." });
      } else if (promos.status === "publicado") {
        summary.ok++;
      }
    }
    // Lo que tenía un error viejo y hoy ya está al día deja de mostrarlo (solo en corridas completas).
    if (!partial && summary.pending === 0) {
      await store.clearErrors(links.filter((l) => l.lastPushError && !touched.has(l.appProductId)).map((l) => l.appProductId));
    }
  } catch (err) {
    summary.failure = shortError(err);
  }
  const status = summary.failure ? "error" : summary.errors > 0 ? "con_errores" : "ok";
  // El cron corre cada 15 min: si no hubo nada que publicar ni errores, no deja fila (eran ~100 por día).
  if (opts.trigger === "cron" && isIdleRun(status, summary)) {
    await store.discardRun(runId);
    return { status, runId, summary };
  }
  await store.finishRun(runId, status === "ok", { ...summary }, now().toISOString());
  return { status, runId, summary };
}
