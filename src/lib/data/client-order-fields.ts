/**
 * Campos de un pedido que la API y las pantallas del cliente reciben.
 * Única lista de campos, compartida por la API y la consulta a D1:
 * se quedan los que usa alguna pantalla y, ante la duda, los que no son
 * internos. Salen solo los internos que ninguna pantalla del cliente usa.
 * Es un recorte de lo que se DEVUELVE: los datos de las bases no cambian.
 * tests/client-order-fields.test.ts falla si una pantalla pide un campo que no está acá.
 */
export const CLIENT_ORDER_FIELDS = [
  "id",
  "status",
  "items_desc",
  "total",
  "delivery_fee",
  "delivery_address",
  "delivery_lat",
  "delivery_lng",
  "payment_method",
  "notes",
  "courier_name",
  "channel",
  "points_earned",
  "created_at",
  "updated_at",
  "accepted_at",
  "ready_at",
  "picked_up_at",
  "delivered_at",
  // Modalidad (migración D1 0028): el seguimiento del cliente muestra «Listo para retirar» en un retiro.
  "fulfillment",
] as const;

export type ClientOrderField = (typeof CLIENT_ORDER_FIELDS)[number];

/**
 * Internos que se dejan de devolver al cliente (siguen en la base, sin cambios).
 * courier_user_id y payment_intent_id existen solo en D1.
 */
export const CLIENT_ORDER_EXCLUDED = [
  "client_id",
  "courier_user_id",
  "payment_intent_id",
  "survey_sent_at",
  "customer_name",
  "fudo_order_id",
  "fudo_sync_status",
  "fudo_sale_type",
  "fudo_sale_state",
  "fudo_source",
  "fudo_payment",
  "fudo_payments",
  "fudo_error",
  "fudo_attempts",
  "fudo_synced_at",
  "delivered_lat",
  "delivered_lng",
  "delivered_accuracy_m",
  "delivered_in_app",
  "geocode_attempts",
  // Venta en Fudo de pedidos de la app (migración D1 0007, solo D1): internos del local.
  "fudo_sale_id",
  "fudo_sale_sync",
  "fudo_sale_error",
  "fudo_sale_claimed_at",
  "fudo_sale_paid_at",
  "fudo_sale_closed_at",
  "fudo_sale_canceled_at",
  // Venta de la API pública que el importador asoció al pedido enviado por /orders (migración D1 0052): interno.
  "fudo_linked_sale_id",
  // Descuento de las ventas de Fudo (migración D1 0050): solo lo ve el staff.
  "discount",
  "discount_label",
  // Saldo a favor usado (migración D1 0024, solo D1): el cliente ya ve el total con el saldo descontado.
  "credit_applied",
  // Pedido programado (migración D1 0036, solo D1): no se lee en el seguimiento, así lo inmediato no depende de la migración.
  "scheduled_for",
  // Confianza de la ubicación (migración D1 0044): aviso interno para el local, el cliente no lo ve.
  "address_verified",
  "address_map_label",
  // Mail de resumen al entregar (migración D1 0038, solo D1): interno.
  "delivery_email_sent_at",
] as const;

/** Columnas con los nombres de la API (montos en pesos). */
export const CLIENT_ORDER_SELECT = CLIENT_ORDER_FIELDS.join(", ");

/** Columnas de D1: los montos viven en centavos; el resto con el mismo nombre. */
const D1_NAME: Partial<Record<ClientOrderField, string>> = { total: "total_cents", delivery_fee: "delivery_fee_cents" };
export const CLIENT_ORDER_D1_COLUMNS = CLIENT_ORDER_FIELDS.map((f) => `o.${D1_NAME[f] ?? f}`).join(", ");

/** Deja solo los campos de CLIENT_ORDER_FIELDS de una fila completa de `orders` (la respuesta al cliente no lleva internos). */
export function pickClientOrder<T extends object>(row: T): Partial<Pick<T, Extract<ClientOrderField, keyof T>>> {
  const out: Record<string, unknown> = {};
  for (const field of CLIENT_ORDER_FIELDS) {
    if (field in row) out[field] = (row as Record<string, unknown>)[field];
  }
  return out as Partial<Pick<T, Extract<ClientOrderField, keyof T>>>;
}
