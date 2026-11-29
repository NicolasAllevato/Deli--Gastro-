/**
 * «Textos y logo» hacia el sitio web (`PUT /site-texts` y `PUT /brand`, ver docs/INTEGRACION.md del sitio).
 *
 * Regla de seguridad: la app solo publica lo que tiene cargado. Con las claves vacías no se publica nada (ni se
 * lee el sitio): primero se usa «Traer del sitio». Armado y comparación son puros; lo que publica nunca lanza.
 */
import { z } from "zod";
import { GambetaError, type GambetaClient } from "./client.ts";
import { LOGO_URL_MAX, TEXT_LIMITS } from "./texts-limits.ts";
import { downloadAppPhoto, downloadSitePhoto, isAllowedAppPhotoUrl, PhotoError } from "./photos.ts";

/** Claves de global_config. `SITE_LOGO_SYNC_KEY` es solo del servidor (no entra en PATCH /api/config). */
export const SITE_TEXTS_KEY = "sitio_textos";
export const SITE_LOGO_KEY = "sitio_logo_url";
export const SITE_LOGO_SYNC_KEY = "sitio_logo_sync";
export const SITE_BRAND_KEYS: ReadonlySet<string> = new Set([SITE_TEXTS_KEY, SITE_LOGO_KEY]);

export { TEXT_LIMITS, LOGO_URL_MAX };

export const siteTextsSchema = z
  .object({
    hero_kicker: z.string().trim().max(TEXT_LIMITS.hero_kicker).optional(),
    hero_lead: z.string().trim().max(TEXT_LIMITS.hero_lead).optional(),
    marquee_items: z.array(z.string().trim().min(1).max(TEXT_LIMITS.marquee_item)).max(TEXT_LIMITS.marquee_items).optional(),
    promos_note: z.string().trim().max(TEXT_LIMITS.promos_note).optional(),
  })
  .strict();

/** Campos de texto que la app tiene cargados (los vacíos no existen: nunca se publican). */
export interface SiteTexts {
  hero_kicker?: string;
  hero_lead?: string;
  marquee_items?: string[];
  promos_note?: string;
}
type TextField = keyof SiteTexts;
const TEXT_FIELDS: readonly TextField[] = ["hero_kicker", "hero_lead", "marquee_items", "promos_note"];
const TEXT_LABELS: Readonly<Record<TextField, string>> = {
  hero_kicker: "lema", hero_lead: "bajada", marquee_items: "marquesina", promos_note: "nota de promociones",
};
const LOGO_LABEL = "logo";

const str = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** Texto del sitio o de la app → solo los campos con contenido, ya recortados y dentro de los límites. */
export function normalizeTexts(raw: unknown): SiteTexts {
  const row = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: SiteTexts = {};
  const kicker = str(row.hero_kicker).slice(0, TEXT_LIMITS.hero_kicker);
  if (kicker) out.hero_kicker = kicker;
  const lead = str(row.hero_lead).slice(0, TEXT_LIMITS.hero_lead);
  if (lead) out.hero_lead = lead;
  const items = Array.isArray(row.marquee_items)
    ? row.marquee_items.map((x) => str(x).slice(0, TEXT_LIMITS.marquee_item)).filter(Boolean).slice(0, TEXT_LIMITS.marquee_items)
    : [];
  if (items.length > 0) out.marquee_items = items;
  const note = str(row.promos_note).slice(0, TEXT_LIMITS.promos_note);
  if (note) out.promos_note = note;
  return out;
}

/** Lo que la app quiere publicar (`global_config.sitio_textos`); un valor corrupto cuenta como «nada cargado». */
export function textsPatchFrom(config: Record<string, unknown>): SiteTexts {
  const parsed = siteTextsSchema.safeParse(config[SITE_TEXTS_KEY]);
  return parsed.success ? normalizeTexts(parsed.data) : {};
}

function sameText(field: TextField, wanted: SiteTexts, current: Record<string, unknown>): boolean {
  if (field === "marquee_items") {
    const a = wanted.marquee_items ?? [];
    const b = Array.isArray(current.marquee_items) ? current.marquee_items.map(str) : [];
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return str(current[field]) === (wanted[field] ?? "");
}

/** Solo los textos cargados en la app que difieren de lo que tiene el sitio (`GET /brand`). */
export function diffTexts(patch: SiteTexts, current: Record<string, unknown>): SiteTexts {
  const out: SiteTexts = {};
  for (const field of TEXT_FIELDS) {
    if (patch[field] !== undefined && !sameText(field, patch, current)) Object.assign(out, { [field]: patch[field] });
  }
  return out;
}

/** Par «logo de la app ↔ URL que le corresponde en el sitio»: evita volver a subir el mismo logo en cada corrida. */
export interface LogoSync {
  app: string;
  site: string;
}

export function parseLogoSync(value: unknown): LogoSync | null {
  const row = (value && typeof value === "object" ? value : null) as Record<string, unknown> | null;
  const app = str(row?.app);
  const site = str(row?.site);
  return app && site ? { app, site } : null;
}

export type LogoPlan =
  | { kind: "none" }
  | { kind: "upload"; sourceUrl: string }
  | { kind: "invalid"; reason: string };

/** Qué hacer con el logo: nada si la app no tiene uno o ya está al día; subirlo si es de nuestro bucket y difiere. */
export function planLogo(config: Record<string, unknown>, brand: Record<string, unknown>, publicBaseUrl: string | null | undefined): LogoPlan {
  const appLogo = str(config[SITE_LOGO_KEY]);
  if (!appLogo) return { kind: "none" };
  const siteLogo = str(brand.logo_url);
  if (siteLogo === appLogo) return { kind: "none" };
  const sync = parseLogoSync(config[SITE_LOGO_SYNC_KEY]);
  if (sync && sync.app === appLogo && sync.site === siteLogo) return { kind: "none" };
  if (!isAllowedAppPhotoUrl(appLogo, publicBaseUrl)) return { kind: "invalid", reason: "El logo no está en el almacenamiento de la app." };
  return { kind: "upload", sourceUrl: appLogo };
}

export interface BrandPlan {
  texts: SiteTexts;
  logo: LogoPlan;
}

/** Diff completo (puro) entre lo cargado en la app y lo que tiene el sitio. */
export function planBrand(config: Record<string, unknown>, brand: Record<string, unknown>, publicBaseUrl: string | null | undefined): BrandPlan {
  return { texts: diffTexts(textsPatchFrom(config), brand), logo: planLogo(config, brand, publicBaseUrl) };
}

/** ¿La app tiene algo cargado para publicar? Sin esto no se toca el sitio. */
export function hasBrandData(config: Record<string, unknown>): boolean {
  return Object.keys(textsPatchFrom(config)).length > 0 || str(config[SITE_LOGO_KEY]) !== "";
}

export function brandFieldLabels(plan: BrandPlan): string[] {
  const labels = (Object.keys(plan.texts) as TextField[]).map((f) => TEXT_LABELS[f]);
  if (plan.logo.kind === "upload") labels.push(LOGO_LABEL);
  return labels;
}

export type TextsStatus = "publicado" | "sin_cambios" | "error";
export interface TextsResult {
  status: TextsStatus;
  /** Campos (en palabras) que se publicaron o se publicarían. */
  fields: string[];
  error?: string;
}

export interface TextsSource {
  readConfig(): Promise<Record<string, unknown>>;
  /** Guarda claves internas (el par del logo) y lo que trae «Traer del sitio». */
  writeConfig(rows: Array<{ key: string; value: unknown }>): Promise<void>;
}

export interface TextsContext {
  fetchImpl?: typeof fetch;
  publicBaseUrl: string | null | undefined;
}

function extensionFor(contentType: string): string {
  return contentType === "image/png" ? "png" : contentType === "image/webp" ? "webp" : "jpg";
}

function failure(err: unknown): string {
  const message = err instanceof GambetaError || err instanceof PhotoError ? err.message : "Error inesperado.";
  return message.slice(0, 200);
}

async function planFromSource(client: GambetaClient, source: TextsSource, ctx: TextsContext): Promise<BrandPlan | null> {
  const config = await source.readConfig();
  if (!hasBrandData(config)) return null;
  return planBrand(config, await client.getBrand(), ctx.publicBaseUrl);
}

/** Vista previa: qué se publicaría ahora. Lanza si el sitio no responde (la ruta lo muestra). */
export async function previewTexts(client: GambetaClient, source: TextsSource, ctx: TextsContext): Promise<TextsResult> {
  const plan = await planFromSource(client, source, ctx);
  const fields = plan ? brandFieldLabels(plan) : [];
  return { status: fields.length > 0 ? "publicado" : "sin_cambios", fields };
}

/** Publica los textos y el logo que cambiaron. Nunca lanza: el error queda en el resultado. */
export async function publishTexts(client: GambetaClient, source: TextsSource, ctx: TextsContext): Promise<TextsResult> {
  const fields: string[] = [];
  try {
    const plan = await planFromSource(client, source, ctx);
    if (!plan) return { status: "sin_cambios", fields };
    if (Object.keys(plan.texts).length > 0) {
      await client.putSiteTexts(plan.texts as Record<string, unknown>);
      fields.push(...(Object.keys(plan.texts) as TextField[]).map((f) => TEXT_LABELS[f]));
    }
    if (plan.logo.kind === "invalid") return { status: "error", fields, error: plan.logo.reason };
    if (plan.logo.kind === "upload") {
      const photo = await downloadAppPhoto(plan.logo.sourceUrl, ctx.publicBaseUrl, ctx.fetchImpl);
      const uploaded = await client.uploadMedia(
        { bytes: photo.bytes, contentType: photo.contentType, filename: `logo.${extensionFor(photo.contentType)}` },
        "brand",
      );
      await client.putBrand({ logo_url: uploaded.url });
      fields.push(LOGO_LABEL);
      // Si no se puede anotar el par, la próxima corrida vuelve a subir el logo: molesto pero seguro.
      await source.writeConfig([{ key: SITE_LOGO_SYNC_KEY, value: { app: plan.logo.sourceUrl, site: uploaded.url } }]).catch(() => undefined);
    }
    return { status: fields.length > 0 ? "publicado" : "sin_cambios", fields };
  } catch (err) {
    return { status: "error", fields, error: failure(err) };
  }
}

/** Línea de la vista previa / del estado; null si no hay nada que decir. */
export function textsLine(result: TextsResult): string | null {
  if (result.status === "sin_cambios") return null;
  if (result.status === "error") return `Textos y logo: ${result.error ?? "no se pudo publicar"}`;
  return `Textos y logo: ${result.fields.join(", ")}`;
}

// ---- «Traer del sitio» ----

export interface ImportDeps extends TextsContext {
  /** Sube el logo descargado a nuestro bucket y devuelve su URL pública; null si el servicio de fotos no está configurado. */
  storeLogo: ((bytes: ArrayBuffer, contentType: string) => Promise<string>) | null;
}

export interface ImportResult {
  /** Campos (en palabras) que se copiaron del sitio a la app. */
  imported: string[];
  /** Cosas que no se pudieron traer (el logo, sobre todo). */
  warnings: string[];
}

/**
 * Copia a la app los textos y el logo que el sitio tiene hoy. Solo llena lo que la app tiene vacío: nunca pisa lo
 * que ya se cargó. El logo se guarda en nuestro bucket (la URL del sitio no entra en la CSP de la app) junto con el par
 * app↔sitio, así la primera publicación no lo vuelve a subir.
 */
export async function importFromSite(client: GambetaClient, source: TextsSource, deps: ImportDeps): Promise<ImportResult> {
  const [config, brand] = await Promise.all([source.readConfig(), client.getBrand()]);
  const have = textsPatchFrom(config);
  const site = normalizeTexts(brand);
  const rows: Array<{ key: string; value: unknown }> = [];
  const imported: string[] = [];
  const warnings: string[] = [];

  const fill: SiteTexts = {};
  for (const field of TEXT_FIELDS) {
    if (have[field] === undefined && site[field] !== undefined) {
      Object.assign(fill, { [field]: site[field] });
      imported.push(TEXT_LABELS[field]);
    }
  }
  if (Object.keys(fill).length > 0) rows.push({ key: SITE_TEXTS_KEY, value: { ...have, ...fill } });

  const siteLogo = str(brand.logo_url);
  if (siteLogo && !str(config[SITE_LOGO_KEY])) {
    try {
      if (!deps.storeLogo) throw new PhotoError("El servicio de fotos no está configurado en el servidor.");
      const photo = await downloadSitePhoto(siteLogo, deps.fetchImpl);
      const url = await deps.storeLogo(photo.bytes, photo.contentType);
      rows.push({ key: SITE_LOGO_KEY, value: url }, { key: SITE_LOGO_SYNC_KEY, value: { app: url, site: siteLogo } });
      imported.push(LOGO_LABEL);
    } catch (err) {
      warnings.push(`Logo: ${err instanceof PhotoError ? err.message : "no se pudo copiar."}`);
    }
  }
  if (rows.length > 0) await source.writeConfig(rows);
  return { imported, warnings };
}
