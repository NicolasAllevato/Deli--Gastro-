/**
 * Catálogo público del sitio (productos con sus variantes y promos con sus ítems): da el nombre del sitio de cada id
 * vinculado en `site_links`, que la app todavía no guarda (`site_products` y `site_promotions` están vacías).
 * Lectura con tiempo máximo y caché corta; si el sitio no responde devuelve null y el bot resuelve por nombres del menú.
 */

export const SITE_PUBLIC_URL = "https://www.la-gambeta.com";

export interface SiteCatalogProduct {
  id: string;
  name: string;
  variants: { id: string; label: string }[];
}

export interface SiteCatalogPromo {
  id: string;
  name: string;
  /** Ítems de la promo: `choice` = lo elige el cliente (el resto viene fijo). */
  items: { name: string; choice: boolean }[];
}

export interface SiteCatalog {
  products: SiteCatalogProduct[];
  promos: SiteCatalogPromo[];
}

export interface SiteCatalogOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** Cuánto vale una lectura buena. */
  ttlMs?: number;
  /** Cuánto se espera antes de volver a intentar después de una falla (no se castiga a cada turno con el tiempo máximo). */
  failTtlMs?: number;
  timeoutMs?: number;
}

const DEFAULTS = { ttlMs: 5 * 60_000, failTtlMs: 30_000, timeoutMs: 3_000 } as const;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

function readProducts(data: unknown): SiteCatalogProduct[] | null {
  if (!Array.isArray(data)) return null;
  const out: SiteCatalogProduct[] = [];
  for (const category of data) {
    if (!isRecord(category) || !Array.isArray(category.products)) continue;
    for (const p of category.products) {
      if (!isRecord(p) || p.active === false) continue;
      const id = text(p.id);
      const name = text(p.name);
      if (!id || !name) continue;
      const variants = Array.isArray(p.variants)
        ? p.variants.flatMap((v) => (isRecord(v) && text(v.id) && text(v.label) ? [{ id: text(v.id)!, label: text(v.label)! }] : []))
        : [];
      out.push({ id, name, variants });
    }
  }
  return out;
}

function readPromos(data: unknown): SiteCatalogPromo[] | null {
  if (!Array.isArray(data)) return null;
  return data.flatMap((p): SiteCatalogPromo[] => {
    if (!isRecord(p) || p.active === false || !text(p.id) || !text(p.name)) return [];
    const items = Array.isArray(p.items)
      ? p.items.flatMap((i) => {
          if (!isRecord(i)) return [];
          const name = (isRecord(i.product) ? text(i.product.name) : null) ?? text(i.notes);
          return name ? [{ name, choice: Boolean(i.choice_group) }] : [];
        })
      : [];
    return [{ id: text(p.id)!, name: text(p.name)!, items }];
  });
}

async function getJson(fetchImpl: typeof fetch, url: string, timeoutMs: number): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { signal: controller.signal, headers: { accept: "application/json" } });
    if (!response.ok) return null;
    const body: unknown = await response.json();
    return isRecord(body) && body.success === true ? body.data : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Lector del catálogo con caché y una sola lectura en vuelo a la vez. Nunca lanza: ante cualquier falla devuelve null. */
export function createSiteCatalogReader(options: SiteCatalogOptions = {}): () => Promise<SiteCatalog | null> {
  const base = (options.baseUrl ?? SITE_PUBLIC_URL).replace(/\/+$/, "");
  const doFetch = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const { ttlMs, failTtlMs, timeoutMs } = { ...DEFAULTS, ...options };
  let cached: { value: SiteCatalog | null; until: number } | null = null;
  let inflight: Promise<SiteCatalog | null> | null = null;

  async function load(): Promise<SiteCatalog | null> {
    const [catalog, promos] = await Promise.all([
      getJson(doFetch, `${base}/api/public/catalog`, timeoutMs),
      getJson(doFetch, `${base}/api/public/promotions`, timeoutMs),
    ]);
    const products = readProducts(catalog);
    const promoList = readPromos(promos);
    const value = products && promoList ? { products, promos: promoList } : null;
    cached = { value, until: now() + (value ? ttlMs : failTtlMs) };
    return value;
  }

  return async () => {
    if (cached && cached.until > now()) return cached.value;
    inflight ??= load().finally(() => {
      inflight = null;
    });
    return inflight;
  };
}
