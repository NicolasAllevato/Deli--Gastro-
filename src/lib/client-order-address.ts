import type { CreateOrderBody } from "./client-order-body.ts";
import { deliveryDetails, formatAddressText, type AddressForm } from "./client-address.ts";
import type { SavedAddressView } from "./client-addresses-schema.ts";
import type { AddressConfidence } from "./address-confidence.ts";

export interface OrderAddress {
  point: { address: string; lat: number; lng: number };
  form: AddressForm | undefined;
  /** Notas del pedido: entre calles y referencias de la dirección, más lo que escribió el cliente. */
  notes: string | undefined;
  /** Solo con `addressId`: lo que la base sabe de la ubicación guardada. Con una dirección nueva lo decide la firma. */
  confidence: AddressConfidence | undefined;
}

export type OrderAddressResult = { ok: true; value: OrderAddress } | { ok: false; status: 400 | 404; error: string };

/**
 * Dirección de entrega de un pedido. Con `addressId` el texto, las partes y las coordenadas salen de la base (de una dirección del
 * propio cliente: `lookup` ya filtra por su sesión), nunca del cuerpo; uno ajeno o inexistente es un 404. Sin él, se usa lo que mandó.
 */
export async function resolveOrderAddress(
  lookup: (id: string) => Promise<SavedAddressView | null>,
  body: Pick<CreateOrderBody, "address" | "addressId" | "addressForm" | "notes">,
): Promise<OrderAddressResult> {
  let point = body.address;
  let form = body.addressForm;
  let confidence: AddressConfidence | undefined;
  if (body.addressId) {
    const saved = await lookup(body.addressId);
    if (!saved) return { ok: false, status: 404, error: "No encontramos esa dirección." };
    point = { address: saved.text, lat: saved.lat, lng: saved.lng };
    form = saved.form;
    if (saved.verified === false) confidence = { verified: false, mapLabel: saved.mapLabel ?? "" };
  } else if (form && point) {
    point = { ...point, address: formatAddressText(form) };
  }
  if (!point) return { ok: false, status: 400, error: "Indicá la dirección de entrega" };
  const notes = form ? [deliveryDetails(form), body.notes].filter(Boolean).join(" · ").slice(0, 300) || undefined : body.notes;
  return { ok: true, value: { point, form, notes, confidence } };
}
