import type { createAdminClient } from "@/utils/db/admin";
import { formatAddressText, normalizeAddressForm, type AddressForm } from "@/lib/client-address";

type Db = ReturnType<typeof createAdminClient>;

/** Guarda la dirección como la del cliente: las partes, la coordenada y el texto armado que leen el bot y el admin. */
export async function saveClientAddress(db: Db, clientId: string, form: AddressForm, point: { lat: number; lng: number }): Promise<void> {
  const f = normalizeAddressForm(form);
  const { error } = await db
    .from("clients")
    .update({
      address: formatAddressText(f),
      address_street: f.street,
      address_number: f.number,
      address_floor: f.floor || null,
      address_between: f.between || null,
      address_locality: f.locality,
      address_notes: f.notes || null,
      address_lat: point.lat,
      address_lng: point.lng,
    })
    .eq("id", clientId);
  if (error) console.error("[client] guardar dirección", error.message);
}
