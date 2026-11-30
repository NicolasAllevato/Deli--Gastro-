/**
 * Modalidad de un pedido: envío a domicilio o retiro en el local (migración D1 0028).
 * Sin imports: la usan la app, los endpoints del bot y el Worker de Fudo.
 */
export const FULFILLMENTS = ["delivery", "pickup"] as const;
export type Fulfillment = (typeof FULFILLMENTS)[number];
export const DEFAULT_FULFILLMENT: Fulfillment = "delivery";

/** Dirección del local por defecto, donde el cliente retira (se edita en `global_config.local_direccion`). */
export const DEFAULT_LOCAL_ADDRESS = "Paraguay 4402";
/** Clave de `global_config` con la dirección del local. */
export const LOCAL_ADDRESS_KEY = "local_direccion";
/** Largo máximo de los textos de «Datos del local». */
export const LOCAL_TEXT_MAX = 120;

/** Dirección del local desde `global_config` (mapa clave → valor): recortada; si falta o está vacía, la de por defecto. */
export function localAddressFrom(config: Record<string, unknown> | null | undefined): string {
  const raw = config?.[LOCAL_ADDRESS_KEY];
  const text = typeof raw === "string" ? raw.trim().slice(0, LOCAL_TEXT_MAX) : "";
  return text || DEFAULT_LOCAL_ADDRESS;
}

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
export function pickupStepCopy(status: string, base: TrackingStepCopy, localAddress: string = DEFAULT_LOCAL_ADDRESS): TrackingStepCopy {
  if (status === "En Camino") return { label: "Listo para retirar", hint: `Listo para retirar en ${localAddress}` };
  if (status === "Finalizados") return { label: "Retirado", hint: base.hint };
  return base;
}

/** Subtítulo del seguimiento de un retiro (null = usar el de envío). */
export function pickupSubtitle(status: string, remainingMinutes: number, localAddress: string = DEFAULT_LOCAL_ADDRESS): string | null {
  if (status === "En Camino") return `Listo para retirar en ${localAddress}`;
  if (status === "Finalizados") return "Retirado";
  if (status === "Recibidos" || status === "En Preparación") return `Estará listo en unos ${remainingMinutes} min`;
  return null;
}

/** Estado tal como lo ve el cliente en su lista de pedidos: en un retiro, «Listo para retirar» y «Retirado». */
export function statusLabelFor(order: { fulfillment?: string | null | undefined }, status: string): string {
  return isPickupOrder(order) ? pickupStepCopy(status, { label: status, hint: "" }).label : status;
}
