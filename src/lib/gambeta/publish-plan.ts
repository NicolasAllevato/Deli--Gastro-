/**
 * Planificador de la publicación al sitio web. Función pura: compara la app (manda) con el sitio y devuelve las
 * operaciones necesarias, cada una con su descripción legible en español. No toca red ni base.
 */
import { MAX_DEACTIVATION_RATIO } from "../shared/deactivation-guard.ts";
import { formatPesos, identityOutcome, isNewId, resolveEdit, type EditPrice, type EditProduct, type EditVariant } from "./products-model.ts";
import type { SiteCategory, SiteProduct, SitePromotion } from "./schemas.ts";
import { describeChoices, parseSiteChoices, sameChoices, type SiteChoice } from "./promo-choices.ts";
import { describeAvailability, parseSiteAvailability, promoAvailability, sameAvailability, type PromoSchedule } from "../promos-schedule.ts";

export { formatPesos, MAX_DEACTIVATION_RATIO };

export interface PlanAppProduct {
  id: string;
  name: string;
  priceCents: number;
  imageUrl: string;
  isActive: boolean;
  /** Interruptor «Mostrar en el sitio web» (products.show_in_site). Ausente = se muestra. */
  showInSite?: boolean;
}

/** Lo que el sitio debe mostrar: activo en la app (Fudo) Y con el interruptor del sitio prendido. */
const sellsOnSite = (p: PlanAppProduct): boolean => p.isActive && p.showInSite !== false;

export interface PlanLink {
  appProductId: string;
  kind: "product" | "promotion";
  siteId: string;
  siteVariantId: string | null;
  pushedImageUrl: string | null;
}

export interface PricePayload {
  id?: string;
  variant_id: string | null;
  channel: string;
  /** null = precio del sitio sin monto: la app no lo toca. */
  amount: number | null;
  active: boolean;
}

export interface PhotoTask {
  sourceUrl: string;
  folder: "products" | "promos";
  /** Vínculos cuya foto es esa: al subirla quedan marcados como «ya enviada». */
  appProductIds: string[];
}

export interface PublishOp {
  kind: "product" | "promotion";
  siteId: string;
  siteName: string;
  /** Cuerpo del PUT sin la foto (la foto se sube aparte y agrega `image_url`). */
  body: Record<string, unknown>;
  photo: PhotoTask | null;
  /** Todos los productos de la app vinculados a este producto/promoción del sitio. */
  appProductIds: string[];
  /** Descripciones legibles, una por cambio. */
  changes: string[];
  deactivates: boolean;
  /** Presente si el producto tiene copia editable en la app (edición de nombre, variantes y precios). */
  edit?: OpEdit;
}

export interface OpEdit {
  /** Ids `new:x` que el sitio va a reemplazar por los reales al guardar. */
  newVariantIds: string[];
  newPriceIds: string[];
  /** Altas y cambios de la edición (sin los precios que manda la app). */
  lines: string[];
  /** Bajas pedidas (aplicadas o no). */
  removals: string[];
  removalsApplied: boolean;
  /** Quedan bajas sin confirmar: la fila no se da por al día. */
  blocked: boolean;
}

export interface PendingRemoval {
  siteId: string;
  name: string;
  items: string[];
}

/** Una baja que el tope de desactivaciones frenó; un admin puede aplicarla a mano. */
export interface BlockedDeactivation {
  kind: "product" | "promotion";
  siteId: string;
  name: string;
  appProductIds: string[];
}

export interface PublishPlan {
  ops: PublishOp[];
  warnings: string[];
  /** Bajas frenadas por el tope compartido (vacío si no se frenó nada). */
  blocked: BlockedDeactivation[];
  /** Bajas de variantes/precios pedidas en la app que esperan confirmación explícita. */
  pendingRemovals: PendingRemoval[];
}

export interface PlanInput {
  appProducts: readonly PlanAppProduct[];
  links: readonly PlanLink[];
  catalog: readonly SiteCategory[];
  promotions: readonly SitePromotion[];
  /** Si viene, solo quedan las operaciones que tocan alguno de estos productos de la app. */
  onlyAppProductIds?: readonly string[];
  /** Copias editables de productos del sitio (vacío o sin definir = no se edita nada). */
  edits?: readonly EditProduct[];
  /** Productos del sitio (por id) cuyas bajas de variantes/precios están confirmadas. Sin confirmar, nunca se elimina. */
  confirmDeletes?: readonly string[];
  /** Si viene, solo quedan las operaciones sobre estos productos del sitio. */
  onlySiteIds?: readonly string[];
  /** Un admin confirmó aplicar las bajas que el tope frenaba. Salta el tope solo en esa corrida. */
  allowMassDeactivation?: boolean;
  /** Programación de promos ya resuelta. Sin ella no se publica la disponibilidad de las promos. */
  promoSchedule?: PromoSchedule;
  /** Elecciones de cada promo (por id de la app). Sin ellas no se publican; una promo sin entrada se publica sin elecciones. */
  promoChoices?: ReadonlyMap<string, SiteChoice[] | null>;
}

/** Canal de las promos del sitio que cubre salón y delivery. */
export const PROMO_CHANNEL = "ambos";

const isOn = (flag: boolean | number | null | undefined): boolean => flag !== false && flag !== 0;

/** Canales de precio que corresponden a la visibilidad de una categoría del sitio. */
export function channelsFor(visibility: string): string[] {
  if (visibility === "salon") return ["salon"];
  if (visibility === "delivery") return ["delivery"];
  return ["salon", "delivery"];
}

const CHANNEL_NAME: Record<string, string> = { salon: "salón", delivery: "delivery" };
const channelName = (c: string): string => CHANNEL_NAME[c] ?? c;

const isWhole = (label: string): boolean => /^(entera|grande)$/i.test(label.trim());

interface PriceBase {
  name: string;
  variants: ReadonlyArray<{ id: string; label: string }>;
  prices: ReadonlyArray<PricePayload>;
}

const sitePayloads = (site: SiteProduct): PricePayload[] =>
  site.prices.map((p) => ({
    ...(p.id ? { id: p.id } : {}),
    variant_id: p.variant_id ?? null,
    channel: p.channel,
    amount: p.amount ?? null,
    active: isOn(p.active),
  }));

const editPayloads = (prices: readonly EditPrice[]): PricePayload[] =>
  prices.map((p) => ({ id: p.id, variant_id: p.variantId, channel: p.channel, amount: p.amount, active: p.active }));

/** Aplica sobre `base` (el producto del sitio, o ya con la edición de la app) los precios que manda la app (Fudo). */
function applyWanted(
  site: PriceBase,
  visibility: string,
  wanted: ReadonlyArray<{ variantId: string | null; amount: number }>,
): { prices: PricePayload[]; changes: string[]; conflicts: string[] } {
  const prices: PricePayload[] = site.prices.map((p) => ({ ...p }));
  const changes: string[] = [];
  const conflicts: string[] = [];
  for (const w of resolveWanted(site, prices, wanted, conflicts)) {
    const label = w.variantId ? (site.variants.find((v) => v.id === w.variantId)?.label ?? null) : null;
    const title = label ? `${site.name} · ${label}` : site.name;
    const mine = prices.filter((p) => p.variant_id === w.variantId);
    const olds = new Set<number>();
    let touched = false;
    for (const p of mine) {
      // Precio sin monto en el sitio: no se reescribe ni se activa.
      if (p.amount === null) continue;
      if (p.amount !== w.amount) {
        olds.add(p.amount);
        p.amount = w.amount;
        touched = true;
      }
    }
    if (touched) changes.push(`${title}: ${[...olds].map(formatPesos).join(" / ")} → ${formatPesos(w.amount)}`);
    if (mine.length === 0) {
      const channels = channelsFor(visibility);
      for (const channel of channels) prices.push({ variant_id: w.variantId, channel, amount: w.amount, active: true });
      changes.push(`${title}: precio nuevo ${formatPesos(w.amount)} (${channels.map(channelName).join(" y ")})`);
    }
  }
  return { prices, changes, conflicts };
}

/**
 * Varios productos de la app pueden estar vinculados a la misma variante del sitio con precios distintos. Mandar todos
 * hace que el último pise al anterior y la corrida siguiente lo revierta: nunca converge. Por variante se deja UN solo
 * precio: el que el sitio ya tiene si coincide con alguno (así no se pisa a ciegas); si no, el del primer vínculo.
 * El desacuerdo se informa para que se corrija el vínculo.
 */
function resolveWanted(
  site: PriceBase,
  current: ReadonlyArray<PricePayload>,
  wanted: ReadonlyArray<{ variantId: string | null; amount: number }>,
  conflicts: string[],
): Array<{ variantId: string | null; amount: number }> {
  const byVariant = new Map<string | null, number[]>();
  for (const w of wanted) byVariant.set(w.variantId, [...(byVariant.get(w.variantId) ?? []), w.amount]);
  const out: Array<{ variantId: string | null; amount: number }> = [];
  for (const [variantId, amounts] of byVariant) {
    const distinct = [...new Set(amounts)];
    const onSite = current.filter((p) => p.variant_id === variantId && p.amount !== null).map((p) => p.amount);
    const amount = distinct.find((a) => onSite.includes(a)) ?? distinct[0];
    out.push({ variantId, amount });
    if (distinct.length > 1) {
      const label = variantId ? (site.variants.find((v) => v.id === variantId)?.label ?? null) : null;
      const title = label ? `${site.name} · ${label}` : site.name;
      conflicts.push(
        `${title}: hay productos de la app con precios distintos (${distinct.map(formatPesos).join(" / ")}) vinculados al mismo precio del sitio; se usa ${formatPesos(amount)}. Corregí el vínculo.`,
      );
    }
  }
  return out;
}

/**
 * Precios del sitio que la app no maneja: sin monto (null) o de variantes sin vínculo, en productos que sí están
 * vinculados. Solo informativo (vista previa); no bloquea la publicación.
 */
export function unownedPriceWarnings(input: Pick<PlanInput, "catalog" | "links">): string[] {
  const linked = new Map<string, Set<string | null>>();
  for (const l of input.links) {
    if (l.kind !== "product") continue;
    linked.set(l.siteId, (linked.get(l.siteId) ?? new Set()).add(l.siteVariantId));
  }
  const out: string[] = [];
  for (const c of input.catalog) {
    for (const p of c.products) {
      const owned = linked.get(p.id);
      if (!owned) continue;
      const labels = new Map(p.variants.map((v) => [v.id, v.label]));
      const nullPrices = p.prices.filter((x) => x.amount === null || x.amount === undefined);
      for (const x of nullPrices) {
        const v = x.variant_id ? labels.get(x.variant_id) : null;
        out.push(`Sitio: ${p.name}${v ? ` · ${v}` : ""} (${channelName(x.channel)}) tiene el precio sin monto; la app no lo toca.`);
      }
      const free = p.variants.filter((v) => !owned.has(v.id));
      for (const v of free) out.push(`Sitio: ${p.name} · ${v.label} no está vinculada a ningún producto de la app; su precio queda sin dueño.`);
    }
  }
  return out;
}

/** El vínculo preferido para la foto: variante «Entera» si hay, si no el primero con foto. */
function pickPhoto(
  links: readonly PlanLink[],
  apps: ReadonlyMap<string, PlanAppProduct>,
  wholeVariantIds: ReadonlySet<string>,
): { app: PlanAppProduct; link: PlanLink } | null {
  const withPhoto = links
    .map((link) => ({ link, app: apps.get(link.appProductId) }))
    .filter((x): x is { link: PlanLink; app: PlanAppProduct } => !!x.app && x.app.imageUrl !== "");
  if (withPhoto.length === 0) return null;
  return withPhoto.find((x) => x.link.siteVariantId && wholeVariantIds.has(x.link.siteVariantId)) ?? withPhoto[0];
}

function photoTask(
  links: readonly PlanLink[],
  apps: ReadonlyMap<string, PlanAppProduct>,
  wholeVariantIds: ReadonlySet<string>,
  folder: PhotoTask["folder"],
): PhotoTask | null {
  const pick = pickPhoto(links, apps, wholeVariantIds);
  if (!pick || pick.app.imageUrl === (pick.link.pushedImageUrl ?? "")) return null;
  const source = pick.app.imageUrl;
  return {
    sourceUrl: source,
    folder,
    appProductIds: links.filter((l) => apps.get(l.appProductId)?.imageUrl === source).map((l) => l.appProductId),
  };
}

function groupBySite(links: readonly PlanLink[], kind: PlanLink["kind"]): Map<string, PlanLink[]> {
  const out = new Map<string, PlanLink[]>();
  for (const l of links) {
    if (l.kind !== kind) continue;
    out.set(l.siteId, [...(out.get(l.siteId) ?? []), l]);
  }
  return out;
}

const samePrices = (a: readonly PricePayload[], b: readonly PricePayload[]): boolean => {
  const norm = (list: readonly PricePayload[]): string =>
    JSON.stringify([...list].map((p) => [p.id ?? "", p.variant_id, p.channel, p.amount, p.active]).sort());
  return norm(a) === norm(b);
};

/**
 * Productos del sitio: UNA sola construcción del PUT por producto, que combina las dos fuentes.
 *  - La app (Fudo) manda el precio de las variantes vinculadas, el estado activo y la foto.
 *  - El editor (copia local en `edits`) maneja nombre, descripción, variantes y los precios no vinculados.
 * Si cambian variantes o precios se manda la lista COMPLETA (el sitio reemplaza). Ver products-model.ts.
 */
function planProducts(input: PlanInput, apps: ReadonlyMap<string, PlanAppProduct>): { ops: PublishOp[]; pending: PendingRemoval[]; warnings: string[] } {
  const ops: PublishOp[] = [];
  const pending: PendingRemoval[] = [];
  const warnings: string[] = [];
  const bySite = new Map<string, { product: SiteProduct; visibility: string; categoryId: string }>();
  for (const c of input.catalog) for (const p of c.products) bySite.set(p.id, { product: p, visibility: c.channel_visibility, categoryId: c.id });
  const linksBySite = groupBySite(input.links, "product");
  const edits = new Map((input.edits ?? []).map((e) => [e.siteId, e]));
  const confirm = new Set(input.confirmDeletes ?? []);

  for (const siteId of new Set([...linksBySite.keys(), ...edits.keys()])) {
    const found = bySite.get(siteId);
    if (!found) continue; // el producto ya no existe en el sitio
    const { product, visibility } = found;
    const linked = (linksBySite.get(siteId) ?? []).filter((l) => apps.has(l.appProductId));
    const local = edits.get(siteId);
    if (linked.length === 0 && !local) continue;
    const outcome = local
      ? resolveEdit(local, product, { owned: new Set(linked.map((l) => l.siteVariantId)), confirmDeletes: confirm.has(siteId) })
      : identityOutcome(product);
    const body: Record<string, unknown> = {};
    const changes: string[] = [...outcome.lines];
    warnings.push(...outcome.warnings);

    const wanted = linked.flatMap((l) => {
      const cents = apps.get(l.appProductId)!.priceCents;
      return cents > 0 ? [{ variantId: l.siteVariantId, amount: Math.round(cents / 100) }] : [];
    });
    const priced = applyWanted({ name: product.name, variants: outcome.variants, prices: editPayloads(outcome.prices) }, visibility, wanted);
    changes.push(...priced.changes);
    warnings.push(...priced.conflicts);

    if (local) {
      if (outcome.name !== product.name) body.name = outcome.name;
      if (!((product.description ?? "").trim() === outcome.description)) body.description = outcome.description || null;
    }
    const variantsChanged =
      outcome.variants.length !== product.variants.length ||
      outcome.variants.some((v, i) => v.id !== editVariantsOf(product)[i]?.id || v.label !== editVariantsOf(product)[i]?.label);
    const pricesChanged = !samePrices(priced.prices, sitePayloads(product));
    if (variantsChanged || pricesChanged) {
      // El sitio reemplaza las listas: siempre completas.
      if (variantsChanged) body.variants = outcome.variants.map((v) => ({ id: v.id, label: v.label }));
      body.prices = priced.prices;
    }
    if (local && Object.keys(body).length > 0) {
      if (product.review_status) {
        body.review_status = product.review_status;
        body.review_note = typeof (product as Record<string, unknown>).review_note === "string" ? (product as Record<string, unknown>).review_note : null;
      }
    }

    if (local && outcome.removals.length > 0 && !outcome.removalsApplied) {
      pending.push({ siteId, name: product.name, items: outcome.removals });
      warnings.push(`${product.name}: falta confirmar la baja de ${outcome.removals.join("; ")}.`);
    }

    let deactivates = false;
    if (linked.length > 0) {
      const shouldBeActive = linked.some((l) => sellsOnSite(apps.get(l.appProductId)!));
      deactivates = !shouldBeActive && isOn(product.active);
      if (shouldBeActive !== isOn(product.active)) {
        body.active = shouldBeActive;
        changes.push(shouldBeActive ? `Mostrar: ${product.name}` : `Ocultar: ${product.name}`);
      }
    }
    if (outcome.removalsApplied) changes.push(...outcome.removals.map((r) => `Eliminar: ${r}`));

    const whole = new Set(product.variants.filter((v) => isWhole(v.label)).map((v) => v.id));
    const photo = photoTask(linked, apps, whole, "products");
    if (photo) changes.push(`Foto nueva: ${product.name}`);

    if (changes.length > 0 || Object.keys(body).length > 0) {
      ops.push({
        kind: "product", siteId, siteName: product.name, body, photo, changes, deactivates,
        appProductIds: linked.map((l) => l.appProductId),
        ...(local
          ? {
              edit: {
                newVariantIds: outcome.variants.filter((v) => isNewId(v.id)).map((v) => v.id),
                newPriceIds: outcome.prices.filter((p) => isNewId(p.id)).map((p) => p.id),
                lines: outcome.lines,
                removals: outcome.removals,
                removalsApplied: outcome.removalsApplied,
                blocked: outcome.removals.length > 0 && !outcome.removalsApplied,
              },
            }
          : {}),
      });
    }
  }
  return { ops, pending, warnings };
}

function editVariantsOf(site: SiteProduct): EditVariant[] {
  return site.variants
    .map((v, i) => ({ v, i }))
    .sort((a, b) => (a.v.sort_order ?? a.i) - (b.v.sort_order ?? b.i) || a.i - b.i)
    .map(({ v }) => ({ id: v.id, label: v.label }));
}

function planPromotions(input: PlanInput, apps: ReadonlyMap<string, PlanAppProduct>): PublishOp[] {
  const ops: PublishOp[] = [];
  const promos = new Map(input.promotions.map((p) => [p.id, p]));
  for (const [siteId, links] of groupBySite(input.links, "promotion")) {
    const promo = promos.get(siteId);
    if (!promo) continue;
    const linked = links.filter((l) => apps.has(l.appProductId));
    if (linked.length === 0) continue;
    const body: Record<string, unknown> = {};
    const changes: string[] = [];

    const cents = apps.get(linked[0].appProductId)!.priceCents;
    if (cents > 0) {
      const amount = Math.round(cents / 100);
      if (promo.price !== amount) {
        body.price = amount;
        changes.push(`Promo ${promo.name}: ${formatPesos(promo.price ?? 0)} → ${formatPesos(amount)}`);
      }
    }
    // Las promos vinculadas (combos) se muestran en salón Y delivery.
    if ((promo.channel ?? "").trim().toLowerCase() !== PROMO_CHANNEL) {
      body.channel = PROMO_CHANNEL;
      changes.push(`Promo ${promo.name}: canal ${promo.channel ?? "sin definir"} → salón y delivery`);
    }
    // El sitio sin el campo `availability` (versión vieja) no recibe nada: mandarlo podría rechazar todo el PUT.
    if (input.promoSchedule && promo.availability !== undefined) {
      const first = apps.get(linked[0].appProductId)!;
      const wanted = promoAvailability(first, input.promoSchedule);
      const current = parseSiteAvailability(promo.availability);
      if (current === undefined || !sameAvailability(current, wanted)) {
        body.availability = wanted;
        changes.push(`Promo ${promo.name}: disponibilidad → ${describeAvailability(wanted)}`);
      }
    }
    // Igual que `availability`: si el sitio no devuelve `choices` (versión vieja), no se le manda.
    if (input.promoChoices && promo.choices !== undefined) {
      const wanted = input.promoChoices.get(linked[0].appProductId) ?? null;
      if (!sameChoices(parseSiteChoices(promo.choices), wanted)) {
        body.choices = wanted;
        changes.push(`Promo ${promo.name}: qué se elige → ${describeChoices(wanted)}`);
      }
    }
    const shouldBeActive = linked.some((l) => sellsOnSite(apps.get(l.appProductId)!));
    const deactivates = !shouldBeActive && isOn(promo.active);
    if (shouldBeActive !== isOn(promo.active)) {
      body.active = shouldBeActive;
      changes.push(shouldBeActive ? `Mostrar promo: ${promo.name}` : `Ocultar promo: ${promo.name}`);
    }
    const photo = photoTask(linked, apps, new Set(), "promos");
    if (photo) changes.push(`Foto nueva: promo ${promo.name}`);

    if (changes.length > 0) {
      ops.push({
        kind: "promotion", siteId, siteName: promo.name, body, photo, changes, deactivates,
        appProductIds: linked.map((l) => l.appProductId),
      });
    }
  }
  return ops;
}

/** Si el plan apaga demasiado de golpe (algo anda mal en la app), no se apaga nada y se avisa. */
function applyGuardrail(ops: PublishOp[], activeOnSite: number, allow = false): Pick<PublishPlan, "ops" | "warnings" | "blocked"> {
  const deactivating = ops.filter((o) => o.deactivates).length;
  if (deactivating === 0 || allow || deactivating <= activeOnSite * MAX_DEACTIVATION_RATIO) return { ops, warnings: [], blocked: [] };
  const blocked = ops
    .filter((o) => o.deactivates)
    .map((o): BlockedDeactivation => ({ kind: o.kind, siteId: o.siteId, name: o.siteName, appProductIds: o.appProductIds }));
  const kept = ops
    .map((o): PublishOp => {
      if (!o.deactivates) return o;
      const { active: _drop, ...body } = o.body;
      void _drop;
      return { ...o, body, deactivates: false, changes: o.changes.filter((c) => !/^Ocultar/.test(c)) };
    })
    .filter((o) => o.changes.length > 0);
  return {
    ops: kept,
    blocked,
    warnings: [
      `Se frenaron ${deactivating} desactivaciones: son más del ${Math.round(MAX_DEACTIVATION_RATIO * 100)} % de los ${activeOnSite} productos activos del sitio. Revisá la app antes de ocultar.`,
    ],
  };
}

export function planPublish(input: PlanInput): PublishPlan {
  const apps = new Map(input.appProducts.map((p) => [p.id, p]));
  const products = planProducts(input, apps);
  const all = [...products.ops, ...planPromotions(input, apps)];
  const activeOnSite =
    input.catalog.flatMap((c) => c.products).filter((p) => isOn(p.active)).length + input.promotions.filter((p) => isOn(p.active)).length;
  const guarded = applyGuardrail(all, activeOnSite, input.allowMassDeactivation);
  const onlySite = input.onlySiteIds ? new Set(input.onlySiteIds) : null;
  const plan: PublishPlan = {
    ...guarded,
    warnings: [...guarded.warnings, ...products.warnings],
    pendingRemovals: onlySite ? products.pending.filter((p) => onlySite.has(p.siteId)) : products.pending,
  };
  let ops = plan.ops;
  let blocked = plan.blocked;
  if (input.onlyAppProductIds) {
    const only = new Set(input.onlyAppProductIds);
    ops = ops.filter((o) => o.appProductIds.some((id) => only.has(id)));
    blocked = blocked.filter((b) => b.appProductIds.some((id) => only.has(id)));
  }
  if (onlySite) {
    ops = ops.filter((o) => onlySite.has(o.siteId));
    blocked = blocked.filter((b) => onlySite.has(b.siteId));
  }
  return { ...plan, ops, blocked };
}

/** Todas las líneas legibles del plan (para la vista previa). */
export const planLines = (plan: PublishPlan): string[] => plan.ops.flatMap((o) => o.changes);
