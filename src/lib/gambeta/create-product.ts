/**
 * Crear en el sitio un producto de la app que todavía no tiene vínculo (`POST /products`) y dejar el vínculo guardado.
 */
import { z } from "zod";
import type { PublishStore } from "../data/site-publish.ts";
import type { GambetaClient } from "./client.ts";
import { parseAppName } from "./match.ts";
import { channelsFor } from "./publish-plan.ts";
import { shortError, uploadAppPhoto, type PublishDeps } from "./publish.ts";
import type { SiteCategory, SiteProduct } from "./schemas.ts";

export const createProductSchema = z
  .object({
    appProductId: z.string().trim().min(1).max(64),
    siteCategoryId: z.string().trim().min(1).max(64),
    /** En qué cartas sale. Ausente = las de la categoría. */
    channels: z.array(z.enum(["salon", "delivery"])).min(1).max(2).optional(),
  })
  .strict();

export class CreateProductError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "CreateProductError";
    this.status = status;
  }
}

const PREFIX = /^(grande de|grande|gde|porci[oó]n de|porci[oó]n|empanada de|empanada)\s+/i;

/** «Grande de muzzarella» → «Muzzarella» (sin los prefijos de tamaño de Fudo). */
export function cleanProductName(raw: string): string {
  const base = raw.replace(/\s+/g, " ").trim().replace(PREFIX, "").trim() || raw.trim();
  return base.charAt(0).toUpperCase() + base.slice(1);
}

const HINT_VARIANT = {
  entera: { label: "Entera" },
  porcion: { label: "Porción" },
  unidad: { label: "unidad", unit: "unidad" },
} as const;

/** Cuerpo del `POST /products`: nombre limpio, una variante si el nombre la indica y los precios del canal de la categoría. */
export function buildCreateBody(
  app: { name: string; priceCents: number },
  category: Pick<SiteCategory, "id" | "channel_visibility">,
  imageUrl?: string,
  channels: readonly string[] = channelsFor(category.channel_visibility),
): Record<string, unknown> {
  const hint = parseAppName(app.name).hint;
  const variant = hint ? { id: "new:a", ...HINT_VARIANT[hint] } : null;
  const amount = Math.round(app.priceCents / 100);
  return {
    category_id: category.id,
    name: cleanProductName(app.name),
    active: true,
    ...(imageUrl ? { image_url: imageUrl } : {}),
    ...(variant ? { variants: [variant] } : {}),
    prices: [...new Set(channels)].map((channel) => ({ ...(variant ? { variant_id: variant.id } : {}), channel, amount, active: true })),
  };
}

export interface CreateProductDeps extends Pick<PublishDeps, "fetchImpl" | "publicBaseUrl" | "now"> {
  store: PublishStore;
  client: GambetaClient;
  linkedBy: string | null;
}

export interface CreateProductResult {
  siteId: string;
  siteVariantId: string | null;
  photo: "subida" | "sin_foto" | "fallo";
  photoError?: string;
}

/**
 * El sitio respondió 2xx pero el cuerpo no se reconoce: el producto probablemente SÍ se creó. Se relee el catálogo y se
 * busca el de ese nombre en la categoría que no esté vinculado (el más reciente por `created_at`). Si no aparece, se
 * avisa con claridad para que nadie reintente a ciegas (un reintento duplicaría el producto).
 */
async function findCreatedByRereading(deps: CreateProductDeps, categoryId: string, sameName: (p: { name: string }) => boolean): Promise<SiteProduct> {
  const notFound = () =>
    new CreateProductError(
      "El sitio respondió algo inesperado y no se pudo confirmar si el producto se creó. Puede haberse creado: revisá el sitio y vinculalo a mano. No lo vuelvas a crear.",
      502,
    );
  let candidates: SiteProduct[];
  try {
    const linked = new Set((await deps.store.listLinks()).map((l) => l.siteId));
    const category = (await deps.client.getCatalog()).find((c) => c.id === categoryId);
    candidates = (category?.products ?? []).filter((p) => sameName(p) && !linked.has(p.id));
  } catch {
    throw notFound();
  }
  const createdAt = (p: SiteProduct) => (typeof p.created_at === "string" ? Date.parse(p.created_at) || 0 : 0);
  const latest = candidates.reduce<SiteProduct | null>((best, p) => (best && createdAt(best) >= createdAt(p) ? best : p), null);
  if (!latest) throw notFound();
  return latest;
}

export async function createProductOnSite(deps: CreateProductDeps, input: z.infer<typeof createProductSchema>): Promise<CreateProductResult> {
  const app = await deps.store.getAppProduct(input.appProductId);
  if (!app) throw new CreateProductError("El producto de la app no existe.", 404);
  if (!app.showInSite) throw new CreateProductError("El producto está marcado como «no mostrar en el sitio web»: prendé el interruptor en la app antes de publicarlo.");
  if (app.priceCents <= 0) throw new CreateProductError("El producto no tiene precio: cargalo en Fudo antes de publicarlo.");
  if ((await deps.store.listLinks()).some((l) => l.appProductId === app.id)) {
    throw new CreateProductError("Este producto ya está vinculado con el sitio.", 409);
  }
  let catalog: SiteCategory[];
  try {
    catalog = await deps.client.getCatalog();
  } catch (err) {
    throw new CreateProductError(shortError(err), 502);
  }
  const category = catalog.find((c) => c.id === input.siteCategoryId);
  if (!category) throw new CreateProductError("La categoría elegida no existe en el sitio.");

  const cleanName = cleanProductName(app.name);
  const sameName = (p: { name: string }) => p.name.trim().toLowerCase() === cleanName.toLowerCase();
  const home = [category, ...catalog].find((c) => c.products.some(sameName));
  const existing = home?.products.find(sameName);
  if (home && existing) {
    throw new CreateProductError(
      `En la categoría «${home.name}» ya existe «${existing.name}» en el sitio: no se creó otro para evitar duplicados. Vinculá el producto existente en lugar de crearlo.`,
      409,
    );
  }

  let imageUrl: string | undefined;
  let photo: CreateProductResult["photo"] = "sin_foto";
  let photoError: string | undefined;
  if (app.imageUrl) {
    try {
      imageUrl = await uploadAppPhoto(deps, app.imageUrl, "products");
      photo = "subida";
    } catch (err) {
      photo = "fallo";
      photoError = shortError(err);
    }
  }
  let created: SiteProduct | null;
  try {
    created = await deps.client.createProduct(buildCreateBody(app, category, imageUrl, input.channels));
  } catch (err) {
    throw new CreateProductError(shortError(err), 502);
  }
  if (!created) created = await findCreatedByRereading(deps, category.id, sameName);
  const wantedLabel = HINT_VARIANT[parseAppName(app.name).hint ?? "entera"].label;
  const hasHint = parseAppName(app.name).hint !== null;
  const variantId = hasHint ? (created.variants.find((v) => v.label === wantedLabel)?.id ?? created.variants[0]?.id ?? null) : null;
  await deps.store.insertLink({
    appProductId: app.id,
    siteId: created.id,
    siteVariantId: variantId,
    linkedBy: deps.linkedBy,
    pushedImageUrl: photo === "subida" ? app.imageUrl : null,
    pushedAt: (deps.now ?? (() => new Date()))().toISOString(),
  });
  return { siteId: created.id, siteVariantId: variantId, photo, ...(photoError ? { photoError } : {}) };
}
