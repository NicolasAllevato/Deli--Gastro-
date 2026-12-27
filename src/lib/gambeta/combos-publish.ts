/**
 * Alta de los combos de la app (Fudo) en el sitio web como promociones (`POST /promotions`), con su vínculo.
 *
 * Reglas:
 *  - Precio y «activo» salen SIEMPRE de Fudo: una vez vinculado el combo, `planPromotions` (publish-plan.ts) los publica.
 *  - Interruptor «Mostrar en el sitio web» apagado: no se da de alta; si ya estaba, `sellsOnSite` lo oculta.
 *  - Solo un admin da de alta, con vista previa y confirmación explícita, por tandas (COMBOS_PER_RUN). Ni el cron ni los
 *    cambios automáticos crean promos: así 60 altas juntas nunca salen sin que alguien las mire.
 *  - Sin duplicados: si el sitio ya tiene una promo con el mismo nombre que ningún combo tiene vinculada, se vincula
 *    esa en lugar de crear otra.
 *  - Plan puro (`planCombos`); el ejecutor nunca lanza por un ítem (el error queda en el resultado).
 */
import { z } from "zod";
import type { PublishAppProduct, PublishLink } from "../data/site-publish.ts";
import { isComboProduct, normalizeText } from "../promo-names.ts";
import { GambetaError } from "./client.ts";
import { PROMO_CHANNEL } from "./publish-plan.ts";
import { OVERLAP_WINDOW_MS, shortError, uploadAppPhoto, type PublishDeps } from "./publish.ts";
import type { SitePromotion } from "./schemas.ts";

/** Altas por corrida: el resto queda para la próxima confirmación. */
export const COMBOS_PER_RUN = 20;

export type ComboCandidate = PublishAppProduct & { categoryName: string | null };

export interface ComboCreate {
  appProductId: string;
  name: string;
  /** Pesos enteros (el sitio guarda pesos, no centavos). */
  price: number;
  imageUrl: string;
}

export interface ComboLinkExisting {
  appProductId: string;
  name: string;
  siteId: string;
  siteName: string;
}

export interface ComboSkip {
  appProductId: string;
  name: string;
  reason: string;
}

export interface CombosPlan {
  /** Combos de la app sin ficha en el sitio. */
  create: ComboCreate[];
  /** Combos cuya ficha ya existe en el sitio sin vínculo: solo se vinculan. */
  link: ComboLinkExisting[];
  skipped: ComboSkip[];
}

export interface CombosInput {
  candidates: readonly ComboCandidate[];
  links: readonly Pick<PublishLink, "appProductId" | "siteId">[];
  promotions: readonly Pick<SitePromotion, "id" | "name">[];
}

const pesos = (cents: number): number => Math.round(cents / 100);

/** Combos activos de la app (Fudo) que todavía no tienen ficha en el sitio. Función pura. */
export function planCombos(input: CombosInput): CombosPlan {
  const linkedApp = new Set(input.links.map((l) => l.appProductId));
  const takenSite = new Set(input.links.map((l) => l.siteId));
  const freePromos = new Map<string, Pick<SitePromotion, "id" | "name">>();
  for (const p of input.promotions) {
    const key = normalizeText(p.name);
    if (!takenSite.has(p.id) && !freePromos.has(key)) freePromos.set(key, p);
  }
  const plan: { create: ComboCreate[]; link: ComboLinkExisting[]; skipped: ComboSkip[] } = { create: [], link: [], skipped: [] };
  const seen = new Set<string>();
  const ordered = [...input.candidates].sort((a, b) => a.name.localeCompare(b.name, "es"));
  for (const c of ordered) {
    if (linkedApp.has(c.id) || !isComboProduct(c.name, c.categoryName, c.priceCents)) continue;
    const skip = (reason: string): void => void plan.skipped.push({ appProductId: c.id, name: c.name, reason });
    if (!c.isActive) { skip("Inactivo en Fudo"); continue; }
    if (!c.showInSite) { skip("Oculto en el sitio (interruptor apagado)"); continue; }
    const key = normalizeText(c.name);
    if (seen.has(key)) { skip("Otro combo tiene el mismo nombre"); continue; }
    seen.add(key);
    const existing = freePromos.get(key);
    if (existing) {
      freePromos.delete(key);
      plan.link.push({ appProductId: c.id, name: c.name, siteId: existing.id, siteName: existing.name });
      continue;
    }
    plan.create.push({ appProductId: c.id, name: c.name.trim(), price: pesos(c.priceCents), imageUrl: c.imageUrl });
  }
  return plan;
}

export interface CombosPreview {
  create: ComboCreate[];
  link: ComboLinkExisting[];
  skipped: ComboSkip[];
  /** Cuántas altas entran en la próxima confirmación y cuántas quedan para después. */
  nextBatch: number;
  remaining: number;
  perRun: number;
}

function toPreview(plan: CombosPlan): CombosPreview {
  const nextBatch = Math.min(plan.create.length, COMBOS_PER_RUN);
  return { ...plan, nextBatch, remaining: plan.create.length - nextBatch, perRun: COMBOS_PER_RUN };
}

async function loadPlan(deps: Pick<PublishDeps, "store" | "client">): Promise<CombosPlan> {
  const [candidates, links, promotions] = await Promise.all([
    deps.store.listAppProductsWithCategory(),
    deps.store.listLinks(),
    deps.client.getPromotions(),
  ]);
  return planCombos({ candidates, links, promotions });
}

/** Vista previa: qué se daría de alta. Lee el sitio y la app; no escribe nada. */
export async function previewCombos(deps: Pick<PublishDeps, "store" | "client">): Promise<CombosPreview> {
  return toPreview(await loadPlan(deps));
}

export interface CombosResult {
  status: "sin_clave" | "ocupado" | "ok" | "con_errores";
  created: number;
  linked: number;
  /** Altas que quedan para la próxima confirmación. */
  remaining: number;
  errors: Array<{ name: string; message: string }>;
  warnings: string[];
}

const createdSchema = z.object({ id: z.string() }).passthrough();

/** Cuerpo del alta: sin `appProductIds` se publica toda la vista previa. */
export const comboSelectionSchema = z.object({
  confirm: z.literal(true),
  appProductIds: z.array(z.string().trim().min(1).max(64)).min(1).max(500).optional(),
});

function selectFromPlan(plan: CombosPlan, ids: readonly string[] | undefined): { plan: CombosPlan; unknown: number } {
  if (!ids) return { plan, unknown: 0 };
  const wanted = new Set(ids);
  const create = plan.create.filter((c) => wanted.has(c.appProductId));
  const link = plan.link.filter((l) => wanted.has(l.appProductId));
  return { plan: { ...plan, create, link }, unknown: wanted.size - create.length - link.length };
}

type LinkDeps = Pick<PublishDeps, "store" | "now">;

async function saveLink(deps: LinkDeps, appProductId: string, siteId: string, linkedBy: string | null, pushedImageUrl: string | null): Promise<void> {
  const inserted = await deps.store.insertLink({
    appProductId, kind: "promotion", siteId, siteVariantId: null, linkedBy,
    pushedImageUrl, pushedAt: (deps.now ?? (() => new Date()))().toISOString(),
  });
  if (!inserted) throw new Error("El combo ya estaba vinculado.");
}

/**
 * Si el sitio respondió 2xx pero con un cuerpo irreconocible, la promo probablemente SÍ se creó: se relee y se busca
 * por nombre una que ningún combo tenga vinculada. Si no aparece se avisa que NO se reintente a ciegas (duplicaría).
 */
async function findCreatedByName(deps: Pick<PublishDeps, "store" | "client">, name: string): Promise<string> {
  const taken = new Set((await deps.store.listLinks()).map((l) => l.siteId));
  const key = normalizeText(name);
  const found = (await deps.client.getPromotions()).find((p) => !taken.has(p.id) && normalizeText(p.name) === key);
  if (!found) throw new Error("El sitio respondió algo inesperado y no se pudo confirmar el alta. Puede haberse creado: revisalo antes de reintentar.");
  return found.id;
}

async function createOnSite(deps: PublishDeps, combo: ComboCreate): Promise<{ siteId: string; pushedImage: string | null; warning: string | null }> {
  let imageUrl: string | undefined;
  let pushedImage: string | null = null;
  let warning: string | null = null;
  if (combo.imageUrl) {
    try {
      imageUrl = await uploadAppPhoto(deps, combo.imageUrl, "promos");
      pushedImage = combo.imageUrl;
    } catch (err) {
      warning = `${combo.name}: se creó sin foto (${shortError(err)}).`;
    }
  } else {
    warning = `${combo.name}: se creó sin foto porque el producto no tiene ninguna.`;
  }
  const body = { name: combo.name, active: true, channel: PROMO_CHANNEL, price: combo.price, ...(imageUrl ? { image_url: imageUrl } : {}) };
  let siteId: string;
  try {
    siteId = (await deps.client.request("POST", "/promotions", createdSchema, body)).id;
  } catch (err) {
    if (!(err instanceof GambetaError) || err.code !== "formato") throw err;
    siteId = await findCreatedByName(deps, combo.name);
  }
  return { siteId, pushedImage, warning };
}

/**
 * Da de alta (y vincula) la próxima tanda de combos, o de los elegidos en `selectedIds`. Solo con confirmación
 * explícita del admin (la ruta lo exige). Nunca lanza: el resultado lleva los errores por combo.
 */
export async function publishCombos(deps: PublishDeps, linkedBy: string | null, selectedIds?: readonly string[]): Promise<CombosResult> {
  const empty: CombosResult = { status: "ok", created: 0, linked: 0, remaining: 0, errors: [], warnings: [] };
  if (!deps.client.hasKey) return { ...empty, status: "sin_clave" };
  const now = deps.now ?? (() => new Date());
  if (await deps.store.hasRunningSince(new Date(now().getTime() - OVERLAP_WINDOW_MS).toISOString())) return { ...empty, status: "ocupado" };
  const runId = (deps.newId ?? (() => crypto.randomUUID()))();
  await deps.store.startRun(runId, "manual", now().toISOString());
  const result: CombosResult = { ...empty, errors: [], warnings: [] };
  try {
    const { plan, unknown } = selectFromPlan(await loadPlan(deps), selectedIds);
    if (unknown > 0) result.warnings.push(`${unknown} elegido(s) ya no estaban pendientes y se ignoraron.`);
    const batch = plan.create.slice(0, COMBOS_PER_RUN);
    result.remaining = plan.create.length - batch.length;
    for (const l of plan.link) {
      try {
        await saveLink(deps, l.appProductId, l.siteId, linkedBy, null);
        result.linked++;
      } catch (err) {
        result.errors.push({ name: l.name, message: shortError(err) });
      }
    }
    for (const combo of batch) {
      try {
        const made = await createOnSite(deps, combo);
        if (made.warning) result.warnings.push(made.warning);
        await saveLink(deps, combo.appProductId, made.siteId, linkedBy, made.pushedImage);
        result.created++;
      } catch (err) {
        result.errors.push({ name: combo.name, message: shortError(err) });
      }
    }
  } catch (err) {
    result.errors.push({ name: "Combos", message: shortError(err) });
  }
  if (result.errors.length > 0) result.status = "con_errores";
  await deps.store
    .finishRun(runId, result.errors.length === 0, { combos: { created: result.created, linked: result.linked, remaining: result.remaining, errors: result.errors.slice(0, 5) } }, now().toISOString())
    .catch((err: unknown) => console.error("[sitio-combos] no se pudo cerrar la corrida", err instanceof Error ? err.message : err));
  return result;
}
