/**
 * Modalidad de un pedido: envío a domicilio o retiro en el local (migración D1 0028).
 * Sin imports: la usan la app, los endpoints del bot y el Worker de Fudo.
 */
export const FULFILLMENTS = ["delivery", "pickup"] as const;
export type Fulfillment = (typeof FULFILLMENTS)[number];
export const DEFAULT_FULFILLMENT: Fulfillment = "delivery";

/** Dirección del local, donde el cliente retira. */
export const LOCAL_ADDRESS = "Paraguay 4402";
/** Etiqueta que ve el admin (tablero, detalle). */
export const PICKUP_LABEL = "Retiro en el local";

/** Valor guardado → modalidad. Lo desconocido o ausente es envío. */
export function parseFulfillment(raw: unknown): Fulfillment {
  return raw === "pickup" ? "pickup" : DEFAULT_FULFILLMENT;
}

/** Si el pedido es para retirar en el local (no lleva dirección, costo de envío ni repartidor). */
export function isPickupOrder(order: { fulfillment?: string | null | undefined }): boolean {
  return order.fulfillment === "pickup";
}
