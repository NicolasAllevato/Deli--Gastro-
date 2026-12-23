/**
 * Revisión de un carrito guardado contra el catálogo de hoy: un carrito que vuelve a abrirse días después puede traer
 * productos que ya no están u opciones que cambiaron. Lógica pura; la lectura está en `cart-check-server.ts`.
 */
import { validateLineOptions, type LineOptionInput, type ModifierCatalog } from "./order-options.ts";
import { isPortalVisible } from "./catalog/visibility.ts";
import { isFudoPromo, promoShownNow, type PromoSchedule } from "./promos-schedule.ts";

export interface CheckProduct {
  id: string;
  name: string;
  price: number;
  fudo_id: number | null;
  is_active?: boolean | number | null;
  show_in_portal?: boolean | number | null;
  category_id?: string | null;
}

/** Cuándo vale hoy una promo programada: sin esto no se revisa el horario. */
export interface PromoWindow {
  schedule: PromoSchedule;
  now: Date;
  categoryName: ReadonlyMap<string, string>;
}

export type CartCheck =
  /** `warning`: la línea es válida pero hoy, a esta hora, no se puede pedir ya (sí programada para cuando vale). No bloquea. */
  | { ok: true; price: number; warning?: string }
  | { ok: false; kind: "gone" | "options"; message: string };

export function checkCartLines(
  lines: ReadonlyArray<{ productId: string; options?: readonly LineOptionInput[] }>,
  products: readonly CheckProduct[],
  catalog: ModifierCatalog,
  docena: { docenaFudoId: number; docenaUnits: number } | null,
  promoWindow?: PromoWindow,
): CartCheck[] {
  const byId = new Map(products.map((p) => [p.id, p]));
  return lines.map((line) => {
    const product = byId.get(line.productId);
    const isDocena = docena !== null && product?.fudo_id != null && Number(product.fudo_id) === docena.docenaFudoId;
    // La docena está oculta del portal (se pide con gustos), pero sí tiene que seguir activa.
    const visible = product ? (isDocena ? product.is_active !== false && product.is_active !== 0 : isPortalVisible(product)) : false;
    if (!product || !visible) return { ok: false, kind: "gone", message: `${product?.name ?? "Un producto"} ya no está disponible.` };
    const checked = validateLineOptions(
      { productName: product.name, productFudoId: product.fudo_id == null ? null : Number(product.fudo_id), isDocena, docenaUnits: docena?.docenaUnits ?? 0, options: line.options },
      catalog,
    );
    if (!checked.ok) return { ok: false, kind: "options", message: checked.message };
    const scheduled =
      promoWindow !== undefined &&
      isFudoPromo({ name: product.name, category: product.category_id ? promoWindow.categoryName.get(product.category_id) : null }) &&
      promoWindow.schedule[product.id] !== undefined &&
      !promoShownNow(product, promoWindow.schedule, "portal", promoWindow.now);
    return {
      ok: true,
      price: Math.round((Number(product.price) + checked.unitExtra) * 100) / 100,
      ...(scheduled ? { warning: `${product.name} no está disponible en este día u horario. Programá el pedido para cuando sí lo esté, o quitala.` } : {}),
    };
  });
}
