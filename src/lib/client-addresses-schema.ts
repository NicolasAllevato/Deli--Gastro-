import { z } from "zod";
import { addressFormSchema } from "./client-order-schema.ts";
import { normalizeAddressForm, type AddressForm } from "./client-address.ts";
import { MAP_LABEL_MAX } from "./address-confidence.ts";

export const MAX_SAVED_ADDRESSES = 5;
export const ADDRESS_LABEL_MAX = 30;
/** Nombre que lleva una dirección guardada sin alias. */
export const DEFAULT_ADDRESS_LABEL = "Dirección";

export const PREFERRED_PAYMENTS = ["Mercado Pago", "Efectivo"] as const;
export type PreferredPayment = (typeof PREFERRED_PAYMENTS)[number];

const label = z.string().trim().max(ADDRESS_LABEL_MAX, `El nombre admite hasta ${ADDRESS_LABEL_MAX} caracteres`);
const lat = z.number().min(-90).max(90);
const lng = z.number().min(-180).max(180);
/** Confianza y etiqueta del punto, tal como salieron de /api/geocode: el servidor solo las cree si la firma las cubre. */
const verified = z.boolean().optional();
const mapLabel = z.string().max(MAP_LABEL_MAX).optional();

export const createAddressSchema = z.object({
  label: label.optional(),
  form: addressFormSchema,
  lat,
  lng,
  proof: z.string().max(128).optional(),
  verified,
  mapLabel,
  /** Hacerla la principal (la primera lo es siempre). */
  makeDefault: z.boolean().optional(),
});

/** Editar: los campos de la dirección viajan juntos con su coordenada; el nombre y la principal van aparte. */
export const updateAddressSchema = z
  .object({
    label: label.optional(),
    form: addressFormSchema.optional(),
    lat: lat.optional(),
    lng: lng.optional(),
    proof: z.string().max(128).optional(),
    verified,
    mapLabel,
    makeDefault: z.literal(true).optional(),
  })
  .refine((v) => (v.form !== undefined) === (v.lat !== undefined) && (v.lat !== undefined) === (v.lng !== undefined), {
    message: "La dirección y su ubicación van juntas.",
  })
  .refine((v) => v.label !== undefined || v.form !== undefined || v.makeDefault !== undefined, { message: "No hay nada para cambiar." });

export const profilePatchSchema = z.object({
  preferredPayment: z.enum(PREFERRED_PAYMENTS).nullable(),
});

/** Alias que se guarda: el escrito, o el genérico si quedó vacío. */
export const labelOrDefault = (raw: string | undefined | null): string => (raw ?? "").replace(/\s+/g, " ").trim() || DEFAULT_ADDRESS_LABEL;

const fold = (s: string): string =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

/** Dos direcciones son la misma si coinciden calle, altura, piso y localidad (sin mayúsculas, tildes ni espacios de más). */
export function addressKey(form: AddressForm): string {
  const f = normalizeAddressForm(form);
  return [f.street, f.number, f.floor, f.locality].map(fold).join("|");
}

/** Dirección guardada tal como la ve el cliente. */
export interface SavedAddressView {
  id: string;
  label: string;
  form: AddressForm;
  text: string;
  lat: number;
  lng: number;
  isDefault: boolean;
  /** Ubicación confirmada por el mapa: `false` = la eligió entre candidatos; `null`/ausente = no se sabe (migración 0044). */
  verified?: boolean | null;
  /** Lugar que encontró el mapa (solo cuando `verified` es false). */
  mapLabel?: string | null;
}

/**
 * Dirección escrita a mano en el local (Fudo) → campos del formulario, para que el cliente la confirme.
 * Es una estimación: «Calle 123, Piso 2, Localidad». Lo que no se reconoce queda vacío o en la calle.
 */
export function guessAddressForm(text: string, defaultLocality: string): AddressForm {
  const parts = text.split(",").map((p) => p.trim()).filter(Boolean);
  const first = parts[0] ?? "";
  const m = /^(.*?)\s+(\d{1,6}[A-Za-z]?)$/.exec(first);
  const street = m ? m[1] : first;
  const number = m ? m[2] : "";
  const rest = parts.slice(1);
  const locality = rest.length > 1 ? rest[rest.length - 1] : (rest.length === 1 && !/\d/.test(rest[0]) ? rest[0] : defaultLocality);
  const floor = rest.length > 1 ? rest.slice(0, -1).join(", ") : rest.length === 1 && /\d/.test(rest[0]) ? rest[0] : "";
  return normalizeAddressForm({ street, number, floor, between: "", locality, notes: "" });
}
