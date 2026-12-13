/**
 * Cartas del sitio web por canal (Salón, Delivery, Promos) con el estado de sincronización contra Fudo.
 * Módulo PURO: no lee nada, solo arma la vista a partir de lo que ya se leyó (catálogo del sitio, vínculos, productos de la app).
 * Los precios y el «activo» salen siempre de Fudo (vía la app): esta vista solo compara, nunca escribe.
 */
import type { SiteCategory, SiteProduct, SitePromotion } from "./schemas.ts";

export type CartaChannel = "salon" | "delivery" | "promos";
export const CARTA_CHANNELS: readonly CartaChannel[] = ["salon", "delivery", "promos"];

export type SyncState = "linked" | "different" | "unlinked" | "inactive" | "no_price";

export interface CartaLink {
  appProductId: string;
  kind: "product" | "promotion";
  siteId: string;
  siteVariantId: string | null;
}

export interface CartaAppProduct {
  id: string;
  name: string;
  priceCents: number;
  isActive: boolean;
}

export interface CartaLinkedProduct {
  id: string;
  name: string;
  price: number;
  isActive: boolean;
}

export interface CartaRow {
  key: string;
  /** Id de la variante del sitio (null = producto sin variantes o promo). */
  variantId: string | null;
  /** Variante del sitio (Entera, Porción, unidad…); null si el producto no tiene variantes. */
  label: string | null;
  /** Precio del sitio para este canal; null si el sitio lo tiene sin monto o no hay precio cargado. */
  sitePrice: number | null;
  state: SyncState;
  /** Producto de la app (= de Fudo) vinculado, si hay. */
  fudoName: string | null;
  fudoPrice: number | null;
  /** Todos los productos de la app vinculados a este renglón; el que se compara va primero. */
  linkedProducts: CartaLinkedProduct[];
  /** Varios productos activos vinculados con precios distintos: la comparación es ambigua. */
  conflict: boolean;
}

export interface CartaItem {
  id: string;
  name: string;
  /** Solo promos: a qué canal aplica. */
  channelLabel: string | null;
  rows: CartaRow[];
  /** Peor estado de sus renglones (para el filtro). */
  state: SyncState;
}

export interface CartaGroup {
  id: string;
  name: string;
  subtitle: string | null;
  items: CartaItem[];
}

export interface CartaSummary {
  products: number;
  rows: number;
  linked: number;
  different: number;
  unlinked: number;
  inactive: number;
  /** Vinculados y activos, pero el sitio no tiene precio en esta carta (no es una diferencia). */
  no_price: number;
  /** Productos que el sitio tiene ocultos (no se ven en esta carta). */
  hidden: number;
}

export interface Carta {
  channel: CartaChannel;
  groups: CartaGroup[];
  summary: CartaSummary;
}

export interface CartasInput {
  catalog: readonly SiteCategory[];
  promotions: readonly SitePromotion[];
  links: readonly CartaLink[];
  appProducts: readonly CartaAppProduct[];
}

const isOn = (flag: boolean | number | null | undefined): boolean => flag !== false && flag !== 0;

const bySort = <T extends { sort_order?: number | null; name: string }>(a: T, b: T): number =>
  (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.name.localeCompare(b.name, "es");

/** ¿La categoría con esa visibilidad se ve en el canal? «ambos» (o cualquier valor desconocido) = en los dos. */
export function visibleIn(visibility: string | null | undefined, channel: "salon" | "delivery"): boolean {
  if (visibility === "salon") return channel === "salon";
  if (visibility === "delivery") return channel === "delivery";
  return true;
}

/** Precio activo de una variante para un canal: el del canal exacto, y si no, el de «ambos». */
export function priceFor(product: SiteProduct, variantId: string | null, channel: "salon" | "delivery"): number | null {
  const candidates = product.prices.filter((p) => isOn(p.active) && (p.variant_id ?? null) === variantId);
  const found = candidates.find((p) => p.channel === channel) ?? candidates.find((p) => p.channel === "ambos");
  return found && found.amount !== null && found.amount !== undefined ? found.amount : null;
}

const STATE_RANK: Readonly<Record<SyncState, number>> = { different: 4, inactive: 3, unlinked: 2, no_price: 1, linked: 0 };
const worst = (states: readonly SyncState[]): SyncState =>
  states.reduce<SyncState>((acc, s) => (STATE_RANK[s] > STATE_RANK[acc] ? s : acc), "linked");

interface Judged {
  state: SyncState;
  fudoName: string | null;
  fudoPrice: number | null;
}

/** Estado de un renglón contra el producto de Fudo vinculado. */
export function judge(sitePrice: number | null, app: CartaAppProduct | null): Judged {
  if (!app) return { state: "unlinked", fudoName: null, fudoPrice: null };
  const fudoPrice = app.priceCents / 100;
  const base = { fudoName: app.name, fudoPrice };
  if (!app.isActive) return { state: "inactive", ...base };
  if (sitePrice === null) return { state: "no_price", ...base };
  const same = Math.round(sitePrice * 100) === Math.round(app.priceCents);
  return { state: same ? "linked" : "different", ...base };
}

interface Found {
  judged: Judged;
  linkedProducts: CartaLinkedProduct[];
  conflict: boolean;
}

type Finder = (kind: CartaLink["kind"], siteId: string, variantId: string | null) => (sitePrice: number | null) => Found;

function linkLookup(links: readonly CartaLink[], apps: ReadonlyMap<string, CartaAppProduct>): Finder {
  const bySite = new Map<string, CartaLink[]>();
  for (const l of links) {
    if (!apps.has(l.appProductId)) continue;
    const key = `${l.kind}:${l.siteId}`;
    bySite.set(key, [...(bySite.get(key) ?? []), l]);
  }
  return (kind, siteId, variantId) => (sitePrice) => {
    const list = (bySite.get(`${kind}:${siteId}`) ?? []).filter((l) => (l.siteVariantId ?? null) === variantId);
    const found = list.map((l) => apps.get(l.appProductId)!);
    // Varios productos pueden apuntar a la misma variante: se compara con uno activo, pero se avisa del conflicto.
    const chosen = found.find((a) => a.isActive) ?? found[0] ?? null;
    const ordered = chosen ? [chosen, ...found.filter((a) => a !== chosen)] : [];
    const activePrices = new Set(found.filter((a) => a.isActive).map((a) => a.priceCents));
    return {
      judged: judge(sitePrice, chosen),
      linkedProducts: ordered.map((a) => ({ id: a.id, name: a.name, price: a.priceCents / 100, isActive: a.isActive })),
      conflict: activePrices.size > 1,
    };
  };
}

function makeRow(key: string, label: string | null, variantId: string | null, sitePrice: number | null, found: Found): CartaRow {
  return { key, label, variantId, sitePrice, ...found.judged, linkedProducts: found.linkedProducts, conflict: found.conflict };
}

function productRows(product: SiteProduct, channel: "salon" | "delivery", find: Finder): CartaRow[] {
  const variants = [...product.variants].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0));
  const slots: Array<{ id: string | null; label: string | null }> =
    variants.length > 0 ? variants.map((v) => ({ id: v.id, label: v.label })) : [{ id: null, label: null }];
  // Precio suelto (sin variante) en un producto que sí las tiene: se muestra aparte en vez de perderlo.
  if (variants.length > 0 && priceFor(product, null, channel) !== null) slots.push({ id: null, label: "Sin variante" });
  return slots.map((s) => {
    const sitePrice = priceFor(product, s.id, channel);
    return makeRow(`${product.id}:${s.id ?? "-"}`, s.label, s.id, sitePrice, find("product", product.id, s.id)(sitePrice));
  });
}

function summarize(groups: readonly CartaGroup[], hidden: number): CartaSummary {
  const s: CartaSummary = { products: 0, rows: 0, linked: 0, different: 0, unlinked: 0, inactive: 0, no_price: 0, hidden };
  for (const g of groups) {
    for (const item of g.items) {
      s.products += 1;
      for (const r of item.rows) {
        s.rows += 1;
        s[r.state] += 1;
      }
    }
  }
  return s;
}

function buildChannelCarta(channel: "salon" | "delivery", input: CartasInput, find: Finder): Carta {
  let hidden = 0;
  const groups: CartaGroup[] = [];
  for (const cat of [...input.catalog].sort(bySort)) {
    if (!visibleIn(cat.channel_visibility, channel)) continue;
    const products = [...cat.products].sort(bySort);
    if (!isOn(cat.active)) {
      hidden += products.length;
      continue;
    }
    const items: CartaItem[] = [];
    for (const p of products) {
      if (!isOn(p.active)) {
        hidden += 1;
        continue;
      }
      const rows = productRows(p, channel, find);
      items.push({ id: p.id, name: p.name, channelLabel: null, rows, state: worst(rows.map((r) => r.state)) });
    }
    if (items.length > 0) groups.push({ id: cat.id, name: cat.name, subtitle: cat.subtitle?.trim() || null, items });
  }
  return { channel, groups, summary: summarize(groups, hidden) };
}

const PROMO_CHANNEL_LABEL: Readonly<Record<string, string>> = { salon: "Salón", delivery: "Delivery", ambos: "Salón y delivery" };

function buildPromosCarta(input: CartasInput, find: Finder): Carta {
  let hidden = 0;
  const items: CartaItem[] = [];
  for (const promo of [...input.promotions].sort(bySort)) {
    if (!isOn(promo.active)) {
      hidden += 1;
      continue;
    }
    const sitePrice = promo.price ?? null;
    const row = makeRow(`${promo.id}:-`, null, null, sitePrice, find("promotion", promo.id, null)(sitePrice));
    const channelLabel = PROMO_CHANNEL_LABEL[promo.channel ?? "ambos"] ?? PROMO_CHANNEL_LABEL.ambos;
    items.push({ id: promo.id, name: promo.name, channelLabel, rows: [row], state: row.state });
  }
  const groups: CartaGroup[] = items.length > 0 ? [{ id: "promos", name: "Promociones", subtitle: null, items }] : [];
  return { channel: "promos", groups, summary: summarize(groups, hidden) };
}

/** Las tres cartas (Salón, Delivery, Promos) del sitio, con el estado de cada renglón. */
export function buildCartas(input: CartasInput): Record<CartaChannel, Carta> {
  const apps = new Map(input.appProducts.map((a) => [a.id, a]));
  const find = linkLookup(input.links, apps);
  return {
    salon: buildChannelCarta("salon", input, find),
    delivery: buildChannelCarta("delivery", input, find),
    promos: buildPromosCarta(input, find),
  };
}

export type StateFilter = SyncState | "conflict" | "all";

/** Filtra por texto (producto, variante, categoría, nombre en Fudo) y por estado; descarta lo que queda vacío. */
export function filterCarta(carta: Carta, query: string, state: StateFilter): CartaGroup[] {
  const q = query.trim().toLowerCase();
  const out: CartaGroup[] = [];
  for (const g of carta.groups) {
    const groupHit = q !== "" && g.name.toLowerCase().includes(q);
    const items = g.items.filter((item) => {
      if (state !== "all" && !item.rows.some((r) => (state === "conflict" ? r.conflict : r.state === state))) return false;
      if (q === "" || groupHit) return true;
      return item.name.toLowerCase().includes(q) || item.rows.some((r) => (r.label ?? "").toLowerCase().includes(q) || (r.fudoName ?? "").toLowerCase().includes(q));
    });
    if (items.length > 0) out.push({ ...g, items });
  }
  return out;
}
