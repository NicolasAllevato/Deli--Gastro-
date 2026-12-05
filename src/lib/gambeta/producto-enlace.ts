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
