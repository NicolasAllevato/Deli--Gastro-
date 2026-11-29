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

/** Textos de un paso del seguimiento del cliente. */
export interface TrackingStepCopy {
  label: string;
  hint: string;
}

/** Seguimiento de un retiro: «En Camino» es «Listo para retirar» y no menciona repartidor. */
export function pickupStepCopy(status: string, base: TrackingStepCopy): TrackingStepCopy {
  if (status === "En Camino") return { label: "Listo para retirar", hint: `Listo para retirar en ${LOCAL_ADDRESS}` };
  if (status === "Finalizados") return { label: "Retirado", hint: base.hint };
  return base;
}

/** Subtítulo del seguimiento de un retiro (null = usar el de envío). */
export function pickupSubtitle(status: string, remainingMinutes: number): string | null {
  if (status === "En Camino") return `Listo para retirar en ${LOCAL_ADDRESS}`;
  if (status === "Finalizados") return "Retirado";
  if (status === "Recibidos" || status === "En Preparación") return `Estará listo en unos ${remainingMinutes} min`;
  return null;
}

/** Estado tal como lo ve el cliente en su lista de pedidos: en un retiro, «Listo para retirar» y «Retirado». */
export function statusLabelFor(order: { fulfillment?: string | null | undefined }, status: string): string {
  return isPickupOrder(order) ? pickupStepCopy(status, { label: status, hint: "" }).label : status;
}
