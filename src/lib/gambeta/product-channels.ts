/**
 * Salón y Delivery de cada producto en el sitio. El sitio es la única fuente: un producto sale en una carta si tiene un precio
 * activo de ese canal. Cada producto de la app maneja solo los precios de su variante vinculada.
 * Nunca se borra un precio: sacar de una carta lo apaga, así se puede volver atrás y la publicación automática no lo recrea.
 */
import { z } from "zod";
import type { PublishAppProduct, PublishLink, PublishStore } from "../data/site-publish.ts";
import type { GambetaClient } from "./client.ts";
import { OVERLAP_WINDOW_MS, shortError } from "./publish.ts";
import type { SiteCategory, SiteProduct } from "./schemas.ts";

export const SITE_CHANNELS = ["salon", "delivery"] as const;
export type SiteChannel = (typeof SITE_CHANNELS)[number];
export type Channels = Record<SiteChannel, boolean>;

export const MAX_CHANNEL_IDS = 100;
export const setChannelSchema = z
  .object({ ids: z.array(z.string().trim().min(1).max(64)).min(1).max(MAX_CHANNEL_IDS), channel: z.enum(SITE_CHANNELS), on: z.boolean() })
  .strict();

export interface ChannelPrice {
  id?: string;
  variant_id: string | null;
  channel: string;
  amount: number | null;
  active: boolean;
}

/**
 * `sitePrice`: pesos que muestra el sitio, solo si difiere del precio de la app.
 * `promotion`: las promos siempre salen en las dos cartas. `missing`: todavía no está en el sitio.
 */
export type ProductChannels = ({ kind: "product"; sitePrice?: number } & Channels) | { kind: "promotion" } | { kind: "missing" };

const isOn = (flag: boolean | number | null | undefined): boolean => flag !== false && flag !== 0;
const other = (channel: SiteChannel): SiteChannel => (channel === "salon" ? "delivery" : "salon");
const covers = (price: ChannelPrice, channel: SiteChannel): boolean => price.channel === channel || price.channel === "ambos";

const pricesOf = (site: SiteProduct): ChannelPrice[] =>
  site.prices.map((p) => ({ ...(p.id ? { id: p.id } : {}), variant_id: p.variant_id ?? null, channel: p.channel, amount: p.amount ?? null, active: isOn(p.active) }));

export function channelsOf(prices: readonly ChannelPrice[], variantId: string | null): Channels {
  const mine = prices.filter((p) => p.variant_id === variantId && p.active);
  return { salon: mine.some((p) => covers(p, "salon")), delivery: mine.some((p) => covers(p, "delivery")) };
}

/** Lista completa de precios con la variante visible exactamente en `want`. `amount`: precio de la app para un canal nuevo. */
export function withChannels(prices: readonly ChannelPrice[], variantId: string | null, want: Channels, amount: number): ChannelPrice[] {
  const exact = (channel: SiteChannel) => prices.some((p) => p.variant_id === variantId && p.channel === channel);
  const both = want.salon && want.delivery;
  const hasShared = prices.some((p) => p.variant_id === variantId && p.channel === "ambos");
  const only: SiteChannel = want.salon ? "salon" : "delivery";
  const next = prices.map((p): ChannelPrice => {
    if (p.variant_id !== variantId) return p;
    if (p.channel === "ambos") {
      if (both) return { ...p, active: true };
      if (!want.salon && !want.delivery) return { ...p, active: false };
      // Ya hay un precio propio de ese canal: el compartido se apaga para no mostrar dos.
      return exact(only) ? { ...p, active: false } : { ...p, channel: only, active: true };
    }
    if (p.channel !== "salon" && p.channel !== "delivery") return p;
    return { ...p, active: want[p.channel] && !(both && hasShared) };
  });
  const now = channelsOf(next, variantId);
  const added = SITE_CHANNELS.filter((c) => want[c] && !now[c]).map((channel): ChannelPrice => {
    const sibling = prices.find((p) => p.variant_id === variantId && p.channel === other(channel) && p.amount !== null);
    return { variant_id: variantId, channel, amount: amount > 0 ? amount : (sibling?.amount ?? null), active: true };
  });
  return [...next, ...added];
}

/** Precio que ve el cliente en el sitio si no es el de la app; `undefined` si coincide o no se muestra. */
function differentPrice(prices: readonly ChannelPrice[], variantId: string | null, priceCents: number): number | undefined {
  const wanted = Math.round(priceCents / 100);
  return prices.find((p) => p.variant_id === variantId && p.active && p.amount !== null && p.amount !== wanted)?.amount ?? undefined;
}

const siteProducts = (catalog: readonly SiteCategory[]): Map<string, SiteProduct> => new Map(catalog.flatMap((c) => c.products.map((p) => [p.id, p] as const)));

/** Qué se ve hoy en cada carta, por producto de la app. Con «Mostrar en el sitio web» apagado no sale en ninguna. */
export function channelStates(apps: readonly PublishAppProduct[], links: readonly PublishLink[], catalog: readonly SiteCategory[]): Record<string, ProductChannels> {
  const byId = siteProducts(catalog);
  const linkOf = new Map(links.map((l) => [l.appProductId, l]));
  return Object.fromEntries(
    apps.map((app): [string, ProductChannels] => {
      const link = linkOf.get(app.id);
      if (link?.kind === "promotion") return [app.id, { kind: "promotion" }];
      const site = link ? byId.get(link.siteId) : undefined;
      if (!link || !site) return [app.id, { kind: "missing" }];
      if (!app.showInSite) return [app.id, { kind: "product", salon: false, delivery: false }];
      const prices = pricesOf(site);
      const sitePrice = differentPrice(prices, link.siteVariantId, app.priceCents);
      return [app.id, { kind: "product", ...channelsOf(prices, link.siteVariantId), ...(sitePrice === undefined ? {} : { sitePrice }) }];
    }),
  );
}

export interface SetChannelDeps {
  store: PublishStore;
  client: GambetaClient;
  /** Prende o apaga «Mostrar en el sitio web» en la app. */
  setShowInSite: (appProductId: string, show: boolean) => Promise<void>;
  now?: () => Date;
  newId?: () => string;
}

export type SetChannelOutcome =
  | { status: "ocupado" }
  | { status: "ok"; states: Record<string, ProductChannels>; errors: Array<{ id: string; name: string; message: string }>; skipped: number };

interface Target { app: PublishAppProduct; link: PublishLink; want: Channels }

function bodyFor(site: SiteProduct, prices: ChannelPrice[], active: boolean): Record<string, unknown> {
  const extra = site as Record<string, unknown>;
  return {
    prices,
    ...(active !== isOn(site.active) ? { active } : {}),
    // Sin reenviarlo, el sitio da por revisado un producto que estaba pendiente.
    ...(site.review_status ? { review_status: site.review_status, review_note: typeof extra.review_note === "string" ? extra.review_note : null } : {}),
  };
}

/** Pone o saca productos de una carta. Un solo guardado por producto del sitio; lo que falla no frena al resto. */
export async function setChannel(deps: SetChannelDeps, input: z.infer<typeof setChannelSchema>): Promise<SetChannelOutcome> {
  const now = deps.now ?? (() => new Date());
  const { store } = deps;
  // La publicación automática manda la lista completa de precios: si corre a la vez, pisaría este cambio.
  if (await store.hasRunningSince(new Date(now().getTime() - OVERLAP_WINDOW_MS).toISOString())) return { status: "ocupado" };
  const runId = (deps.newId ?? (() => crypto.randomUUID()))();
  await store.startRun(runId, "manual", now().toISOString());
  const errors: Array<{ id: string; name: string; message: string }> = [];
  let saved = 0;
  try {
    const [apps, links, catalog] = await Promise.all([store.listAppProducts(), store.listLinks(), deps.client.getCatalog()]);
    const appById = new Map(apps.map((a) => [a.id, a]));
    const byId = siteProducts(catalog);
    const before = channelStates(apps, links, catalog);
    const ids = new Set(input.ids);
    const targets = links.flatMap((link): Target[] => {
      const app = appById.get(link.appProductId);
      const state = before[link.appProductId];
      if (!app || !ids.has(app.id) || state?.kind !== "product") return [];
      return [{ app, link, want: { salon: state.salon, delivery: state.delivery, [input.channel]: input.on } }];
    });
    const after: Record<string, ProductChannels> = {};
    for (const siteId of new Set(targets.map((t) => t.link.siteId))) {
      const site = byId.get(siteId)!;
      const mine = targets.filter((t) => t.link.siteId === siteId);
      const shown = (t: Target): boolean => t.want.salon || t.want.delivery;
      const prices = mine.reduce((list, t) => withChannels(list, t.link.siteVariantId, t.want, Math.round(t.app.priceCents / 100)), pricesOf(site));
      const active = links.some((l) => {
        const app = l.kind === "product" && l.siteId === siteId ? appById.get(l.appProductId) : undefined;
        const target = mine.find((t) => t.app.id === app?.id);
        return !!app?.isActive && (target ? shown(target) : app.showInSite);
      });
      try {
        await deps.client.putProduct(siteId, bodyFor(site, prices, active));
        for (const t of mine) {
          if (t.app.showInSite !== shown(t)) await deps.setShowInSite(t.app.id, shown(t));
          after[t.app.id] = { kind: "product", ...t.want };
          saved++;
        }
      } catch (err) {
        mine.filter((t) => !after[t.app.id]).forEach((t) => errors.push({ id: t.app.id, name: t.app.name, message: shortError(err) }));
      }
    }
    return { status: "ok", states: after, errors, skipped: ids.size - targets.length };
  } finally {
    await store.finishRun(runId, errors.length === 0, { ops: saved + errors.length, ok: saved, errors: errors.length, pending: 0 }, now().toISOString());
  }
}
