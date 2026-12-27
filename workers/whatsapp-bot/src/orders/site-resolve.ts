/**
 * Del pedido del sitio a líneas de la app, sin modelo (puro: sin red ni base). Los ids y los precios salen siempre del menú
 * y de los vínculos del servidor; el texto del cliente solo elige entre ellos. Lo que no se puede resolver queda como duda.
 */
import type { MenuItem, OptionGroup, SiteLink } from "../repo/types.ts";
import type { SiteCatalog, SiteCatalogProduct } from "./site-catalog.ts";
import type { SiteOrder, SiteOrderLine } from "./site-order.ts";
import { safeName } from "./site-reply.ts";
import { cleanName, containsWords, isDozenName, nameWords, optionWords, sameWords, splitCount } from "./site-names.ts";

export interface ResolveContext {
  menu: readonly MenuItem[];
  groups: Readonly<Record<string, OptionGroup>>;
  links: readonly SiteLink[];
  catalog: SiteCatalog | null;
  /** Promo del día que hoy no se vende: se avisa antes de preguntar sus gustos y bebidas. */
  unavailableToday?: (product: MenuItem) => boolean;
}

export interface PlanLine {
  site: SiteOrderLine;
  qty: number;
  product: MenuItem | null;
  /** Con más de uno y sin `product`, el cliente tiene que elegir. */
  candidates: MenuItem[];
  missing: boolean;
  /** Está en la app pero hoy no se vende (promo de otro día). */
  dayBlocked: boolean;
  skipped: boolean;
  /** Opciones elegidas POR UNIDAD de la línea (option_id → cantidad). */
  unit: Record<number, number>;
  /** El sitio mandó «Docena de empanadas» como si fuera un gusto. */
  docena: boolean;
  /** Grupos con más gustos de los que entran: se vuelve a preguntar desde cero. */
  redo: string[];
  /** Los gustos no se reparten parejo entre las unidades de la línea. */
  split: boolean;
  /** El producto tiene grupos de opciones en la app. */
  grouped: boolean;
  /** Lo que el cliente eligió en el sitio dentro de una promo que la app no registra (va como nota). */
  choiceNames: string[];
  /** Componentes que ninguna opción de la app recibió (lo fijo de la promo, o lo elegido en el sitio que la app no registra). */
  unmatched: string[];
}

export interface SitePlan {
  lines: PlanLine[];
  cancelled: boolean;
  groups: Readonly<Record<string, OptionGroup>>;
}

export interface DoubtOption {
  id: string | number;
  name: string;
}

export type Doubt =
  | { kind: "product"; line: number; title: string; need: number; options: DoubtOption[] }
  | { kind: "options"; line: number; title: string; group: string; parent: string; need: number; options: DoubtOption[]; included: boolean; docena: boolean }
  | { kind: "missing"; line: number; name: string; why?: "day" }
  | { kind: "split"; line: number; name: string };

export interface Pick {
  /** Posición en `options` de la duda. */
  index: number;
  qty: number;
}

// ---------- a qué producto de la app corresponde cada línea ----------

const LOOSE_QUERY = new Set(["promo", "gaseosa", "linea", "pizza", "clasica", "comun"]);
const VARIANT_DEFAULT = "entera";

const inMenu = (menu: readonly MenuItem[], ids: Iterable<string>): MenuItem[] => {
  const wanted = new Set(ids);
  return menu.filter((m) => wanted.has(m.id));
};

const promoName = (name: string): string => name.replace(/^\s*promo\s+/i, "");

function siteVariant(product: SiteCatalogProduct, option: string | null): string | "all" | null {
  const label = (v: { label: string }): string => nameWords(v.label).size ? [...nameWords(v.label)].join(" ") : v.label;
  if (option) {
    const wanted = [...nameWords(option)].join(" ");
    return product.variants.find((v) => label(v) === wanted)?.id ?? "all";
  }
  if (product.variants.length === 0) return null;
  if (product.variants.length === 1) return product.variants[0]!.id;
  return product.variants.find((v) => label(v) === VARIANT_DEFAULT)?.id ?? "all";
}

/** Sin ninguna fila de vínculo se busca por nombres (null); vinculado pero dado de baja en la app no se vende (vacío). */
function viaLinks(line: SiteOrderLine, ctx: ResolveContext): MenuItem[] | null {
  const { catalog, links } = ctx;
  if (!catalog || links.length === 0) return null;
  const query = nameWords(promoName(line.name));
  const promo = catalog.promos.find((p) => sameWords(nameWords(promoName(p.name)), query));
  if (promo) {
    const mine = links.filter((l) => l.kind === "promotion" && l.site_id === promo.id);
    return mine.length === 0 ? null : inMenu(ctx.menu, mine.map((l) => l.app_product_id));
  }
  const product = catalog.products.find((p) => sameWords(nameWords(p.name), nameWords(line.name)));
  if (!product) return null;
  const mine = links.filter((l) => l.kind === "product" && l.site_id === product.id);
  if (mine.length === 0) return null;
  const variant = siteVariant(product, line.option);
  const chosen = variant === null || variant === "all" ? mine : mine.filter((l) => l.site_variant_id === variant || l.site_variant_id === null);
  return inMenu(ctx.menu, new Set((chosen.length > 0 ? chosen : mine).map((l) => l.app_product_id)));
}

/** Respaldo sin catálogo: productos del menú cuyas palabras incluyen las del sitio, los más parecidos primero. */
function viaNames(line: SiteOrderLine, menu: readonly MenuItem[]): MenuItem[] {
  const base = nameWords(promoName(line.name), LOOSE_QUERY);
  if (/\bcon\s*\/\s*sin\b/i.test(line.name)) {
    base.delete("con");
    base.delete("sin");
  }
  const withOption = new Set(base);
  if (line.option) for (const w of nameWords(/^entera$/i.test(line.option) ? "grande" : line.option)) withOption.add(w);
  const lineaFamily = /l[ií]nea/i.test(line.name);
  for (const query of [withOption, base]) {
    const hits = menu.filter((m) => containsWords(nameWords(m.name), query));
    if (hits.length === 0) continue;
    if (lineaFamily) return hits;
    const exact = hits.filter((m) => sameWords(nameWords(m.name), query));
    if (exact.length > 0) return exact;
    const smallest = Math.min(...hits.map((m) => nameWords(m.name).size));
    const closest = hits.filter((m) => nameWords(m.name).size === smallest);
    const bigOnes = !line.option ? closest.filter((m) => nameWords(m.name).has("grande")) : [];
    return bigOnes.length > 0 ? bigOnes : closest;
  }
  return [];
}

// ---------- opciones (gustos y bebidas) de cada línea ----------

const groupsOf = (product: MenuItem, groups: Readonly<Record<string, OptionGroup>>): { id: string; group: OptionGroup }[] =>
  (product.groups ?? []).flatMap((id) => {
    const group = groups[String(id)];
    return group && group.options.length > 0 ? [{ id: String(id), group }] : [];
  });

/** Cuántas opciones lleva cada unidad del grupo (la docena suelta no trae mínimo: son 12). */
const groupNeed = (product: MenuItem, group: OptionGroup): number => (group.min && group.min > 0 ? group.min : isDozenName(product.name) ? 12 : 0);
const groupCap = (product: MenuItem, group: OptionGroup): number => (isDozenName(product.name) ? groupNeed(product, group) : (group.max ?? groupNeed(product, group)));

function matchOption(name: string, groups: readonly { id: string; group: OptionGroup }[]): { groupId: string; optionId: number } | null {
  const query = optionWords(name);
  const all = groups.flatMap(({ id, group }) => group.options.map((o) => ({ groupId: id, optionId: o.id, words: optionWords(o.name) })));
  const exact = all.filter((o) => sameWords(o.words, query));
  if (exact.length > 0) return { groupId: exact[0]!.groupId, optionId: exact[0]!.optionId };
  const part = all.filter((o) => containsWords(o.words, query));
  if (part.length === 0) return null;
  const smallest = Math.min(...part.map((o) => o.words.size));
  const closest = part.filter((o) => o.words.size === smallest);
  return closest.length === 1 ? { groupId: closest[0]!.groupId, optionId: closest[0]!.optionId } : null;
}

/** Calcula las opciones de la línea desde lo que escribió el sitio debajo de la promo. */
function settle(line: PlanLine, allGroups: Readonly<Record<string, OptionGroup>>): PlanLine {
  const product = line.product;
  if (!product) return line;
  const groups = groupsOf(product, allGroups);
  if (groups.length === 0) return { ...line, grouped: false, unit: {}, docena: false, redo: [], split: false, unmatched: [...line.site.components] };
  const totals = new Map<number, number>();
  let docena = false;
  const unmatched: string[] = [];
  for (const component of line.site.components) {
    const { n, name } = splitCount(component);
    if (isDozenName(name)) {
      docena = true;
      continue;
    }
    const hit = matchOption(name, groups);
    if (hit) totals.set(hit.optionId, (totals.get(hit.optionId) ?? 0) + n);
    else unmatched.push(component);
  }
  const split = [...totals.values()].some((n) => n % line.qty !== 0);
  const unit: Record<number, number> = {};
  if (!split) for (const [id, n] of totals) unit[id] = n / line.qty;
  const redo: string[] = [];
  for (const { id, group } of groups) {
    const ids = new Set(group.options.map((o) => o.id));
    const assigned = Object.entries(unit).filter(([k]) => ids.has(Number(k))).reduce((sum, [, n]) => sum + n, 0);
    if (assigned > groupCap(product, group)) {
      redo.push(id);
      for (const k of Object.keys(unit)) if (ids.has(Number(k))) delete unit[Number(k)];
    }
  }
  return { ...line, grouped: true, unit, docena, redo, split, unmatched };
}

function catalogChoices(line: SiteOrderLine, ctx: ResolveContext): string[] {
  const promo = ctx.catalog?.promos.find((p) => sameWords(nameWords(promoName(p.name)), nameWords(promoName(line.name))));
  if (!promo) return [];
  const chosen = promo.items.filter((i) => i.choice).map((i) => nameWords(i.name));
  return line.components.filter((c) => chosen.some((words) => sameWords(words, nameWords(splitCount(c).name))));
}

function lineFor(site: SiteOrderLine, ctx: ResolveContext): PlanLine {
  const base: PlanLine = {
    site, qty: site.qty, product: null, candidates: [], missing: false, dayBlocked: false, skipped: false, unit: {}, docena: false, redo: [], split: false, grouped: false,
    choiceNames: catalogChoices(site, ctx), unmatched: [],
  };
  const candidates = viaLinks(site, ctx) ?? viaNames(site, ctx.menu);
  if (candidates.length === 0) return { ...base, missing: true };
  if (candidates.length > 1) return { ...base, candidates };
  if (ctx.unavailableToday?.(candidates[0]!)) return { ...base, product: candidates[0]!, missing: true, dayBlocked: true };
  return settle({ ...base, product: candidates[0]! }, ctx.groups);
}

export function buildPlan(order: SiteOrder, ctx: ResolveContext): SitePlan {
  return { lines: order.lines.map((l) => lineFor(l, ctx)), cancelled: false, groups: ctx.groups };
}

// ---------- dudas ----------

const assignedIn = (line: PlanLine, group: OptionGroup): number => {
  const ids = new Set(group.options.map((o) => o.id));
  return Object.entries(line.unit).filter(([k]) => ids.has(Number(k))).reduce((sum, [, n]) => sum + n, 0);
};

const INCLUDED_GROUP = /bebida|gaseosa|cerveza|lata/i;

export function pendingDoubts(plan: SitePlan): Doubt[] {
  const doubts: Doubt[] = [];
  plan.lines.forEach((line, index) => {
    if (line.skipped) return;
    if (line.missing) return void doubts.push({ kind: "missing", line: index, name: line.site.name, ...(line.dayBlocked ? { why: "day" as const } : {}) });
    if (!line.product) {
      return void doubts.push({ kind: "product", line: index, title: line.site.name, need: line.qty, options: line.candidates.map((m) => ({ id: m.id, name: cleanName(m.name) })) });
    }
    if (line.split) return void doubts.push({ kind: "split", line: index, name: line.site.name });
    for (const { id, group } of groupsOf(line.product, plan.groups)) {
      const need = groupNeed(line.product, group);
      const redo = line.redo.includes(id);
      const have = redo ? 0 : assignedIn(line, group);
      if (need <= 0 || have >= need) continue;
      doubts.push({
        kind: "options", line: index, title: `${group.name} de ${line.site.name}`, group: group.name, parent: line.site.name, need: need - have,
        options: group.options.map((o) => ({ id: o.id, name: cleanName(o.name) })), included: INCLUDED_GROUP.test(group.name), docena: line.docena && !INCLUDED_GROUP.test(group.name),
      });
    }
  });
  return doubts;
}

/** Lo que se pregunta ahora, en este orden: primero lo que no se puede vender (un SÍ o NO), después lo que hay que elegir. Lo mismo al leer la respuesta. */
export function doubtsToAsk(plan: SitePlan): Doubt[] {
  const all = pendingDoubts(plan).filter((d) => d.kind !== "split");
  const missing = all.filter((d) => d.kind === "missing");
  return missing.length > 0 ? missing : all;
}

// ---------- respuestas ----------

const replaceLine = (plan: SitePlan, at: number, lines: PlanLine[]): SitePlan => ({ ...plan, lines: [...plan.lines.slice(0, at), ...lines, ...plan.lines.slice(at + 1)] });

/**
 * Aplica la respuesta del cliente a una duda y devuelve el plan nuevo (el original no se toca). Las cantidades elegidas tienen que
 * sumar exactamente lo que la duda pide; si no, el plan queda igual.
 */
export function applyPicks(plan: SitePlan, doubt: Doubt, answer: Pick[] | "yes" | "no"): SitePlan {
  const line = plan.lines[doubt.line];
  if (!line) return plan;
  if (doubt.kind === "missing") {
    if (answer === "no") return { ...plan, cancelled: true };
    return answer === "yes" ? replaceLine(plan, doubt.line, [{ ...line, skipped: true }]) : plan;
  }
  if (typeof answer === "string" || doubt.kind === "split") return plan;
  const total = answer.reduce((n, p) => n + p.qty, 0);
  const valid = answer.every((p) => p.qty > 0 && doubt.options[p.index] !== undefined);
  if (!valid || total !== doubt.need) return plan;
  if (doubt.kind === "product") {
    const lines = answer.map((p) => settle({ ...line, qty: p.qty, product: line.candidates.find((m) => m.id === doubt.options[p.index]!.id)!, candidates: [] }, plan.groups));
    return replaceLine(plan, doubt.line, lines);
  }
  const unit = { ...line.unit };
  for (const p of answer) {
    const id = Number(doubt.options[p.index]!.id);
    unit[id] = (unit[id] ?? 0) + p.qty;
  }
  return replaceLine(plan, doubt.line, [{ ...line, unit, redo: [] }]);
}

export interface PlanItem {
  product_id: string;
  qty: number;
  options?: { option_id: number; qty: number }[];
}

/** Líneas para cotizar: mismos productos con las mismas opciones se suman. Solo ids del servidor. */
export function planItems(plan: SitePlan): PlanItem[] {
  const merged = new Map<string, PlanItem>();
  for (const line of plan.lines) {
    if (line.skipped || !line.product) continue;
    const options = Object.entries(line.unit).map(([id, qty]) => ({ option_id: Number(id), qty })).sort((a, b) => a.option_id - b.option_id);
    const key = `${line.product.id}|${options.map((o) => `${o.option_id}x${o.qty}`).join(",")}`;
    const before = merged.get(key);
    merged.set(key, before ? { ...before, qty: before.qty + line.qty } : { product_id: line.product.id, qty: line.qty, ...(options.length > 0 ? { options } : {}) });
  }
  return [...merged.values()];
}

/** Productos del sitio que el cliente aceptó dejar afuera (sin vínculo con la app). */
export const skippedNames = (plan: SitePlan): string[] => plan.lines.filter((l) => l.skipped).map((l) => safeName(l.site.name));

/** Lo elegido en el sitio dentro de una promo cuyos gustos la app no registra: va como nota para que la cocina lo vea. */
export function choiceNotes(plan: SitePlan): string {
  return plan.lines
    .map((l) => ({ l, names: l.choiceNames.filter((c) => l.unmatched.includes(c)) }))
    .filter(({ l, names }) => !l.skipped && l.product && names.length > 0)
    .map(({ l, names }) => `${cleanName(l.site.name)}: ${names.join(", ")}`)
    .join(" · ");
}
