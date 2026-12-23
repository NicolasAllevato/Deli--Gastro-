import { normalizeOptions } from "./order-options.ts";

/** Opción elegida de una línea del carrito. `qty` es por unidad de la línea; `unitPrice` en pesos por cada unidad de la opción. */
export interface CartOption {
  option_id: number;
  qty: number;
  name: string;
  unitPrice: number;
}

/**
 * Identidad de una línea: producto + opciones. Dos docenas con gustos distintos son líneas distintas;
 * sin opciones la clave es el id del producto, igual que en los carritos guardados antes de las opciones.
 */
export function cartLineKey(productId: string, options: readonly Pick<CartOption, "option_id" | "qty">[] | undefined): string {
  const normalized = normalizeOptions(options?.map((o) => ({ option_id: o.option_id, qty: o.qty })));
  if (normalized.length === 0) return productId;
  return `${productId}|${normalized.map((o) => `${o.option_id}x${o.qty}`).join(",")}`;
}

/** Lo que suman las opciones al precio de una unidad. */
export const optionsExtra = (options: readonly CartOption[] | undefined): number =>
  Math.round((options ?? []).reduce((sum, o) => sum + o.unitPrice * o.qty, 0) * 100) / 100;

/** «12 Carne, 6 Jamón y queso»: el resumen que se muestra bajo el nombre. */
export const describeCartOptions = (options: readonly CartOption[] | undefined): string =>
  (options ?? []).map((o) => `${o.qty} ${o.name}`).join(", ");

/** Lo que manda el checkout a la API: sin nombres ni precios (el servidor los resuelve). */
export const apiOptions = (options: readonly CartOption[] | undefined): Array<{ option_id: number; qty: number }> | undefined =>
  options && options.length > 0 ? options.map((o) => ({ option_id: o.option_id, qty: o.qty })) : undefined;

export interface CartProduct {
  id: string;
  name: string;
  price: number;
  image_url: string;
}

export interface CartLine extends CartProduct {
  /** Producto + opciones: identifica la línea (el `id` solo no alcanza, hay docenas con gustos distintos). */
  key: string;
  qty: number;
  /** Elegidas en el selector; ausentes en productos sin opciones y en carritos guardados antes de existir. */
  options?: CartOption[];
}
