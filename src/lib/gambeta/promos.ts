/**
 * Promociones del sitio web editables desde la app (`/promotions` del sitio, ver docs/INTEGRACION.md).
 *
 * Reglas:
 *  - La app es dueña de la promo recién después de «Traer del sitio»: con la tabla vacía no se publica NADA (ni se lee el sitio).
 *  - Fuentes de cada campo (para que no peleen con `planPromotions` de publish-plan.ts):
 *      · Promo VINCULADA a un producto de la app (site_links, kind «promotion»): precio, estado (activa) y foto salen del
 *        producto (lo publica planPromotions). Este módulo solo publica nombre, descripción, ítems, vigencia y condiciones.
 *      · Promo NO vinculada: este módulo publica además precio, activa y foto.
 *  - El PUT del sitio es parcial: solo se manda lo que cambió. `items[]` reemplaza la lista completa, así que solo viaja
 *    (completa) cuando los ítems cambiaron.
 *  - Baja = desactivar (active=false). Nada se borra del sitio.
 *  - Armado, comparación y plan son puros; lo que publica nunca lanza.
 */
import { z } from "zod";
import type { ImportedPromo, PromoEdit, PromoItem, PromoRow, PromosSource } from "../data/site-promos.ts";
import { isoOrNull } from "./promos-dates.ts";
import { GambetaError, type GambetaClient } from "./client.ts";
import { downloadAppPhoto, downloadSitePhoto, isAllowedAppPhotoUrl, PhotoError } from "./photos.ts";
import type { SitePromotion } from "./schemas.ts";

export const PROMO_LIMITS = { name: 160, description: 1000, terms: 2000, imageUrl: 500, items: 30, notes: 300, group: 120 } as const;
/** Un alta reclamada hace menos de esto se considera en curso en otra corrida. */
export const CREATE_CLAIM_WINDOW_MS = 5 * 60_000;

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const orNull = (v: unknown): string | null => str(v) || null;

export { isoOrNull, isoToDayKey, dayKeyToStartIso, dayKeyToEndIso, promoStatus, type PromoStatus } from "./promos-dates.ts";

// ---- Validación de lo que edita el admin ----

const itemSchema = z
  .object({
    product_id: z.string().trim().max(100).nullish().transform((v) => v || null),
    quantity: z.number().int().min(1).max(99),
    variant_id: z.string().trim().max(100).nullish().transform((v) => v || null),
    choice_group: z.string().trim().max(PROMO_LIMITS.group).nullish().transform((v) => v || null),
    notes: z.string().trim().max(PROMO_LIMITS.notes).nullish().transform((v) => v || null),
  })
  .strict()
  .refine((i) => i.product_id !== null || i.notes !== null, { message: "Cada ítem necesita un producto o una aclaración." });

const isoField = z
  .string()
  .nullish()
  .transform((v, ctx) => {
    if (!v || !v.trim()) return null;
    const iso = isoOrNull(v);
    if (!iso) ctx.addIssue({ code: "custom", message: "Fecha inválida." });
    return iso;
  });

export const promoEditSchema = z
  .object({
    name: z.string().trim().min(1, "Falta el nombre.").max(PROMO_LIMITS.name),
    description: z.string().trim().max(PROMO_LIMITS.description).default(""),
    items: z.array(itemSchema).max(PROMO_LIMITS.items).default([]),
    startAt: isoField,
    endAt: isoField,
    terms: z.string().trim().max(PROMO_LIMITS.terms).default(""),
    imageUrl: z.string().trim().max(PROMO_LIMITS.imageUrl).default(""),
    price: z.number().int().min(0).max(1_000_000_000).nullish().transform((v) => v ?? null),
    active: z.boolean(),
  })
  .strict()
  .refine((p) => !p.startAt || !p.endAt || Date.parse(p.startAt) <= Date.parse(p.endAt), { message: "La fecha de fin es anterior a la de inicio.", path: ["endAt"] });

export function parsePromoEdit(raw: unknown): { ok: true; value: PromoEdit } | { ok: false; error: string } {
  const r = promoEditSchema.safeParse(raw);
  return r.success ? { ok: true, value: r.data } : { ok: false, error: r.error.issues[0]?.message ?? "Datos inválidos." };
}

// ---- Del sitio a la app ----

export function normalizeItems(raw: unknown): PromoItem[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((x): PromoItem => {
    const i = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
    const q = typeof i.quantity === "number" && Number.isFinite(i.quantity) ? Math.round(i.quantity) : 1;
    return { product_id: orNull(i.product_id), quantity: Math.min(99, Math.max(1, q)), variant_id: orNull(i.variant_id), choice_group: orNull(i.choice_group), notes: orNull(i.notes) };
  });
}

const isOn = (flag: unknown): boolean => flag !== false && flag !== 0;
const pesos = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null);

/** Promo del sitio → campos de la app (la foto se resuelve aparte). */
export function siteToImported(site: SitePromotion, id: string): ImportedPromo {
  const extra = site as Record<string, unknown>;
  return {
    id, siteId: site.id, name: site.name.trim(), description: str(site.description), items: normalizeItems(site.items),
    startAt: isoOrNull(site.start_at), endAt: isoOrNull(site.end_at), terms: str(site.terms), imageUrl: "", imageSiteUrl: str(site.image_url),
    price: pesos(site.price), channel: orNull(site.channel), active: isOn(site.active),
    sortOrder: typeof extra.sort_order === "number" ? extra.sort_order : null,
  };
}

// ---- Plan (puro) ----

export interface PromoOp {
  rowId: string;
  /** null = alta (POST). */
  siteId: string | null;
  name: string;
  /** Cuerpo sin la foto (si hay foto se sube aparte y agrega `image_url`). */
  body: Record<string, unknown>;
  photoSource: string | null;
  changes: string[];
}

export interface PromosPlan {
  ops: PromoOp[];
  warnings: string[];
}

export interface PlanPromosInput {
  rows: readonly PromoRow[];
  sitePromos: readonly SitePromotion[];
  /** Ids de promos del sitio vinculadas a un producto de la app (precio, estado y foto salen del producto). */
  linkedSiteIds: ReadonlySet<string>;
  publicBaseUrl: string | null | undefined;
}

/** Ítems en el formato del PUT: sin claves vacías. */
function itemsBody(items: readonly PromoItem[]): Array<Record<string, unknown>> {
  return items.map((i) => ({
    quantity: i.quantity,
    ...(i.product_id ? { product_id: i.product_id } : {}),
    ...(i.variant_id ? { variant_id: i.variant_id } : {}),
    ...(i.choice_group ? { choice_group: i.choice_group } : {}),
    ...(i.notes ? { notes: i.notes } : {}),
  }));
}

const sameItems = (a: readonly PromoItem[], b: readonly PromoItem[]): boolean => JSON.stringify(itemsBody(a)) === JSON.stringify(itemsBody(b));
const money = (n: number | null): string => (n === null ? "sin precio" : `$${n.toLocaleString("es-AR")}`);

function photoDecision(row: PromoRow, siteImage: string, publicBaseUrl: string | null | undefined): { source: string | null; warning: string | null } {
  if (!row.imageUrl) return { source: null, warning: null };
  if (row.imageSiteUrl && row.imageSiteUrl === siteImage) return { source: null, warning: null };
  if (!isAllowedAppPhotoUrl(row.imageUrl, publicBaseUrl)) return { source: null, warning: `Promo ${row.name}: la foto no está en el almacenamiento de la app.` };
  return { source: row.imageUrl, warning: null };
}

function planUpdate(row: PromoRow, site: SitePromotion, input: PlanPromosInput): { op: PromoOp | null; warning: string | null } {
  const linked = input.linkedSiteIds.has(site.id);
  const body: Record<string, unknown> = {};
  const changes: string[] = [];
  const set = (label: string, key: string, value: unknown): void => {
    body[key] = value;
    changes.push(label);
  };
  if (row.name !== str(site.name)) set("nombre", "name", row.name);
  if (row.description !== str(site.description)) set("descripción", "description", row.description);
  if (!sameItems(row.items, normalizeItems(site.items))) set("ítems", "items", itemsBody(row.items));
  if (row.startAt !== isoOrNull(site.start_at)) set("inicio", "start_at", row.startAt);
  if (row.endAt !== isoOrNull(site.end_at)) set("fin", "end_at", row.endAt);
  if (row.terms !== str(site.terms)) set("condiciones", "terms", row.terms);
  let warning: string | null = null;
  let photoSource: string | null = null;
  if (!linked) {
    // Precio null en la app = «no lo manejo»: nunca se manda null para borrar el del sitio.
    if (row.price !== null && row.price !== pesos(site.price)) set(`precio ${money(pesos(site.price))} → ${money(row.price)}`, "price", row.price);
    if (row.active !== isOn(site.active)) set(row.active ? "mostrar" : "ocultar", "active", row.active);
    const photo = photoDecision(row, str(site.image_url), input.publicBaseUrl);
    photoSource = photo.source;
    warning = photo.warning;
    if (photoSource) changes.push("foto");
  }
  if (changes.length === 0) return { op: null, warning };
  return { op: { rowId: row.id, siteId: site.id, name: row.name, body, photoSource, changes }, warning };
}

function planCreate(row: PromoRow, input: PlanPromosInput): { op: PromoOp; warning: string | null } {
  const body: Record<string, unknown> = { name: row.name, active: row.active, channel: row.channel ?? "delivery" };
  if (row.description) body.description = row.description;
  if (row.items.length > 0) body.items = itemsBody(row.items);
  if (row.startAt) body.start_at = row.startAt;
  if (row.endAt) body.end_at = row.endAt;
  if (row.terms) body.terms = row.terms;
  if (row.price !== null) body.price = row.price;
  const photo = photoDecision(row, "", input.publicBaseUrl);
  return {
    op: { rowId: row.id, siteId: null, name: row.name, body, photoSource: photo.source, changes: ["promo nueva"] },
    warning: photo.warning,
  };
}

/** Diff entre lo que tiene la app y lo que tiene el sitio. Tabla vacía → plan vacío. */
export function planPromos(input: PlanPromosInput): PromosPlan {
  const bySite = new Map(input.sitePromos.map((p) => [p.id, p]));
  const ops: PromoOp[] = [];
  const warnings: string[] = [];
  for (const row of input.rows) {
    if (row.siteId === null) {
      const { op, warning } = planCreate(row, input);
      ops.push(op);
      if (warning) warnings.push(warning);
      continue;
    }
    const site = bySite.get(row.siteId);
    if (!site) {
      warnings.push(`Promo ${row.name}: ya no existe en el sitio; no se publica.`);
      continue;
    }
    const { op, warning } = planUpdate(row, site, input);
    if (op) ops.push(op);
    if (warning) warnings.push(warning);
  }
  return { ops, warnings };
}

// ---- Ejecución ----

export type PromosStatus = "publicado" | "sin_cambios" | "error";
export interface PromosResult {
  status: PromosStatus;
  /** Cambios (en palabras) que se publicaron o se publicarían. */
  fields: string[];
  error?: string;
  warnings?: string[];
}

export interface PromosContext {
  fetchImpl?: typeof fetch;
  publicBaseUrl: string | null | undefined;
  now?: () => Date;
}

const failure = (err: unknown): string => (err instanceof GambetaError || err instanceof PhotoError ? err.message : "Error inesperado.").slice(0, 200);
const extensionFor = (ct: string): string => (ct === "image/png" ? "png" : ct === "image/webp" ? "webp" : "jpg");
const createdSchema = z.object({ id: z.string() }).passthrough();

async function loadPlan(client: GambetaClient, source: PromosSource, ctx: PromosContext, linkedSiteIds: ReadonlySet<string>): Promise<PromosPlan> {
  const rows = await source.list();
  if (rows.length === 0) return { ops: [], warnings: [] };
  return planPromos({ rows, sitePromos: await client.getPromotions(), linkedSiteIds, publicBaseUrl: ctx.publicBaseUrl });
}

const lines = (plan: PromosPlan): string[] => plan.ops.map((o) => `${o.name}: ${o.changes.join(", ")}`);

/** Vista previa. Lanza si el sitio no responde (la ruta lo muestra). */
export async function previewPromos(client: GambetaClient, source: PromosSource, ctx: PromosContext, linkedSiteIds: ReadonlySet<string>): Promise<PromosResult> {
  const plan = await loadPlan(client, source, ctx, linkedSiteIds);
  return { status: plan.ops.length > 0 ? "publicado" : "sin_cambios", fields: lines(plan), warnings: plan.warnings };
}

async function runOp(client: GambetaClient, source: PromosSource, op: PromoOp, ctx: PromosContext): Promise<string | null> {
  const now = (ctx.now ?? (() => new Date()))();
  if (op.siteId === null) {
    const stale = new Date(now.getTime() - CREATE_CLAIM_WINDOW_MS).toISOString();
    if (!(await source.claimCreate(op.rowId, now.toISOString(), stale))) return null; // otra corrida la está dando de alta
  }
  const body: Record<string, unknown> = { ...op.body };
  let imageSiteUrl: string | undefined;
  let photoError: string | null = null;
  if (op.photoSource) {
    try {
      const photo = await downloadAppPhoto(op.photoSource, ctx.publicBaseUrl, ctx.fetchImpl);
      const uploaded = await client.uploadMedia({ bytes: photo.bytes, contentType: photo.contentType, filename: `foto.${extensionFor(photo.contentType)}` }, "promos");
      body.image_url = uploaded.url;
      imageSiteUrl = uploaded.url;
    } catch (err) {
      photoError = `Foto: ${failure(err)}`;
    }
  }
  try {
    let siteId: string | undefined;
    if (op.siteId === null) siteId = (await client.request("POST", "/promotions", createdSchema, body)).id;
    else if (Object.keys(body).length > 0) await client.putPromotion(op.siteId, body);
    await source.recordPush(op.rowId, { pushedAt: now.toISOString(), error: photoError, siteId, imageSiteUrl });
  } catch (err) {
    const message = failure(err);
    await source.recordPush(op.rowId, { pushedAt: null, error: message }).catch(() => undefined);
    return message;
  }
  return photoError;
}

/** Publica lo que cambió. Nunca lanza: el error queda en el resultado. Tabla vacía → no toca ni lee el sitio. */
export async function publishPromos(client: GambetaClient, source: PromosSource, ctx: PromosContext, linkedSiteIds: ReadonlySet<string>): Promise<PromosResult> {
  const fields: string[] = [];
  const errors: string[] = [];
  try {
    const plan = await loadPlan(client, source, ctx, linkedSiteIds);
    for (const op of plan.ops) {
      const error = await runOp(client, source, op, ctx);
      if (error) errors.push(`${op.name}: ${error}`);
      else fields.push(`${op.name}: ${op.changes.join(", ")}`);
    }
    if (errors.length > 0) return { status: "error", fields, error: errors.slice(0, 3).join(" · "), warnings: plan.warnings };
    return { status: fields.length > 0 ? "publicado" : "sin_cambios", fields, warnings: plan.warnings };
  } catch (err) {
    return { status: "error", fields, error: failure(err) };
  }
}

export function promosLine(result: PromosResult): string | null {
  if (result.status === "sin_cambios") return null;
  if (result.status === "error") return `Promos: ${result.error ?? "no se pudo publicar"}`;
  return `Promos: ${result.fields.join("; ")}`;
}

// ---- «Traer del sitio» ----

export interface PromosImportDeps {
  fetchImpl?: typeof fetch;
  /** Guarda la foto descargada en nuestro bucket y devuelve su URL pública; null si el servicio no está configurado. */
  storeImage: ((bytes: ArrayBuffer, contentType: string) => Promise<string>) | null;
  newId?: () => string;
}

export interface PromosImportResult {
  imported: number;
  skipped: number;
  warnings: string[];
}

/**
 * Copia a la app las promos del sitio que todavía no están (por id del sitio). Nunca pisa una promo ya importada.
 * La foto se copia a nuestro bucket (la URL del sitio no entra en la CSP) y queda el par app↔sitio, así la primera
 * publicación no la vuelve a subir. Si la foto no se puede copiar, la promo entra sin foto y se avisa.
 */
export async function importPromosFromSite(client: GambetaClient, source: PromosSource, deps: PromosImportDeps): Promise<PromosImportResult> {
  const [sitePromos, existing] = await Promise.all([client.getPromotions(), source.list()]);
  const have = new Set(existing.map((r) => r.siteId).filter((x): x is string => x !== null));
  const fresh = sitePromos.filter((p) => !have.has(p.id));
  const newId = deps.newId ?? (() => crypto.randomUUID());
  const warnings: string[] = [];
  const rows: ImportedPromo[] = [];
  for (const site of fresh) {
    const row = siteToImported(site, newId());
    if (row.imageSiteUrl) {
      try {
        if (!deps.storeImage) throw new PhotoError("El servicio de fotos no está configurado en el servidor.");
        const photo = await downloadSitePhoto(row.imageSiteUrl, deps.fetchImpl);
        rows.push({ ...row, imageUrl: await deps.storeImage(photo.bytes, photo.contentType) });
        continue;
      } catch (err) {
        warnings.push(`Foto de ${row.name}: ${err instanceof PhotoError ? err.message : "no se pudo copiar."}`);
        rows.push({ ...row, imageSiteUrl: "" });
        continue;
      }
    }
    rows.push(row);
  }
  const imported = await source.insertImported(rows);
  return { imported, skipped: sitePromos.length - fresh.length, warnings };
}
