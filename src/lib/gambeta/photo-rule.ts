/**
 * Regla de fotos del sitio: las fotos salen de la foto del producto en la app. Un producto sin foto no se muestra en el
 * sitio, salvo las bebidas (cervezas, vinos, aguas, gaseosas...), que se muestran aunque no tengan.
 */

/** Categorias de bebidas, por nombre (de la app o del sitio): "Cervezas y otras bebidas (salon)", "Vinos", "Aguas"... */
const BEVERAGE_CATEGORY = /\b(cervezas?|bebidas?|vinos?|aguas?|gaseosas?)\b/i;

export const isBeverageCategory = (...names: ReadonlyArray<string | null | undefined>): boolean =>
  names.some((n) => !!n && BEVERAGE_CATEGORY.test(n));

/** El sitio puede mostrar el producto en cuanto a la foto: con foto en la app, o bebida. */
export const photoAllowsShowing = (hasPhoto: boolean, ...categoryNames: ReadonlyArray<string | null | undefined>): boolean =>
  hasPhoto || isBeverageCategory(...categoryNames);
