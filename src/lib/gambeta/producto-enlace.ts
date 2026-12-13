/**
 * Enlace «abrir este producto del sitio» entre Catálogo → Cartas del sitio y Configuración → Sitio web.
 * Módulo PURO (sin red ni base): arma la URL y lee el parámetro `?producto=<id del sitio>`.
 */

export const PRODUCTO_PARAM = "producto";
const SITIO_PATH = "/admin/sitio";

/** Id del elemento HTML del producto en la pantalla de la carta del sitio (destino del ancla y del scroll). */
export const productoAnchorId = (siteId: string): string => `producto-${siteId}`;

/** URL de Configuración → Sitio web abierta directamente en un producto del sitio. Sin id, la pantalla general. */
export function sitioProductoHref(siteId: string | null | undefined): string {
  const id = siteId?.trim();
  if (!id) return SITIO_PATH;
  return `${SITIO_PATH}?${PRODUCTO_PARAM}=${encodeURIComponent(id)}#${encodeURIComponent(productoAnchorId(id))}`;
}

/** Producto pedido en la URL, o null si falta o está vacío. */
export function readProductoParam(search: string | URLSearchParams | null | undefined): string | null {
  if (search === null || search === undefined) return null;
  const params = typeof search === "string" ? new URLSearchParams(search) : search;
  const value = params.get(PRODUCTO_PARAM)?.trim();
  return value ? value : null;
}

/** El producto pedido solo cuenta si existe en la carta del sitio (si no, no se abre nada). */
export function resolveProductoTarget<T extends { siteId: string }>(products: readonly T[], requested: string | null): T | null {
  if (!requested) return null;
  return products.find((p) => p.siteId === requested) ?? null;
}

const PRODUCTOS_PATH = "/admin/productos";
const VINCULAR_PARAM = "vincular";
const SITIO_PARAM = "sitio";

export interface SiteTarget {
  kind: "product" | "promotion";
  siteId: string;
  variantId: string | null;
}

/** Id del renglón de un producto de la app en la tabla «Vincular productos». */
export const vincularRowId = (appProductId: string): string => `vincular-${appProductId}`;

/** Configuración → Sitio web, con el selector de vínculo de ese producto de la app enfocado. */
export const vincularAppHref = (appProductId: string): string => `${SITIO_PATH}?${VINCULAR_PARAM}=${encodeURIComponent(appProductId)}`;

/** Configuración → Sitio web para elegir qué producto de la app corresponde a un producto (o promo) del sitio sin vincular. */
export function vincularSitioHref(t: SiteTarget): string {
  const value = t.kind === "promotion" ? `m:${t.siteId}` : `${t.siteId}:${t.variantId ?? ""}`;
  return `${SITIO_PATH}?${SITIO_PARAM}=${encodeURIComponent(value)}`;
}

/** Valor del selector de vínculos para un producto/variante/promo del sitio. */
export const selectValueOf = (t: SiteTarget): string =>
  t.kind === "promotion" ? `m:${t.siteId}` : `p:${t.siteId}:${t.variantId ?? ""}`;

const readParam = (search: string | URLSearchParams | null | undefined, name: string): string | null => {
  if (search === null || search === undefined) return null;
  const params = typeof search === "string" ? new URLSearchParams(search) : search;
  const value = params.get(name)?.trim();
  return value ? value : null;
};

export const readVincularParam = (search: string | URLSearchParams | null | undefined): string | null => readParam(search, VINCULAR_PARAM);

export function readSitioParam(search: string | URLSearchParams | null | undefined): SiteTarget | null {
  const raw = readParam(search, SITIO_PARAM);
  if (!raw) return null;
  if (raw.startsWith("m:")) return raw.length > 2 ? { kind: "promotion", siteId: raw.slice(2), variantId: null } : null;
  const at = raw.indexOf(":");
  const siteId = at < 0 ? raw : raw.slice(0, at);
  const variantId = at < 0 ? "" : raw.slice(at + 1);
  return siteId ? { kind: "product", siteId, variantId: variantId || null } : null;
}

/** Catálogo de productos con el formulario de ese producto abierto (lee `?producto=<id>`). */
export const productoAppHref = (appProductId: string): string => `${PRODUCTOS_PATH}?${PRODUCTO_PARAM}=${encodeURIComponent(appProductId)}`;

const words = (name: string): string[] =>
  name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4);

/** Productos de la app con más palabras en común con `name` (en Fudo se llaman parecido, no igual); null si ninguno. */
export function idsWithSimilarName(products: ReadonlyArray<{ id: string; name: string }>, name: string): Set<string> | null {
  const wanted = new Set(words(name));
  const scored = products.map((p) => ({ id: p.id, score: new Set(words(p.name).filter((w) => wanted.has(w))).size }));
  const best = Math.max(0, ...scored.map((s) => s.score));
  return best === 0 ? null : new Set(scored.filter((s) => s.score === best).map((s) => s.id));
}
