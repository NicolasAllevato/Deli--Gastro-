import { chooseGeocodeMatch, GEOCODE_MAX_KM } from "./geocode-match.ts";
import { haversineKm } from "./restaurant.ts";
import type { GeocodeResult } from "./geocode.ts";
import type { GeoPoint } from "./zones.ts";

/** Dirección del cliente en campos separados (checkout del portal y columnas `clients.address_*`). Sin I/O. */
export interface AddressForm {
  street: string;
  number: string;
  floor: string;
  between: string;
  locality: string;
  notes: string;
}

export const EMPTY_ADDRESS_FORM: AddressForm = { street: "", number: "", floor: "", between: "", locality: "", notes: "" };

/** Tope de cada campo: lo valida el servidor y el input del formulario. */
export const ADDRESS_LIMITS = { street: 80, number: 10, floor: 30, between: 80, locality: 60, notes: 120 } as const;

const clean = (s: string): string => s.replace(/\s+/g, " ").trim();

export function normalizeAddressForm(form: AddressForm): AddressForm {
  return {
    street: clean(form.street),
    number: clean(form.number),
    floor: clean(form.floor),
    between: clean(form.between),
    locality: clean(form.locality),
    notes: clean(form.notes),
  };
}

/** Calle, altura y localidad completas: lo mínimo para ubicar la dirección. */
export const isAddressSearchable = (form: AddressForm): boolean => {
  const f = normalizeAddressForm(form);
  return f.street.length >= 3 && f.number.length >= 1 && f.locality.length >= 2;
};

/** Texto que se manda al geocoder: sin piso ni depto, que hacen fallar la búsqueda. */
export function geocodeQuery(form: AddressForm): string {
  const f = normalizeAddressForm(form);
  return `${f.street} ${f.number}, ${f.locality}`;
}

/** «Calle Altura, Piso, Localidad»: el texto de `clients.address` y de `orders.delivery_address`. */
export function formatAddressText(form: AddressForm): string {
  const f = normalizeAddressForm(form);
  return [`${f.street} ${f.number}`.trim(), f.floor, f.locality].filter(Boolean).join(", ");
}

/** Entre calles y referencias, para las notas del pedido (el piso ya va en la dirección). */
export function deliveryDetails(form: AddressForm): string {
  const f = normalizeAddressForm(form);
  return [f.between && `Entre ${f.between}`, f.notes && `Ref: ${f.notes}`].filter(Boolean).join(" · ");
}

export interface AddressSearch {
  /** Resultado único y confiable: se toma sin pedirle un clic al cliente. */
  match: GeocodeResult | null;
  /** Candidatos cercanos al local, para elegir cuando no hay un match confiable. */
  candidates: GeocodeResult[];
}

export function resolveAddressSearch(query: string, results: readonly GeocodeResult[], near: GeoPoint): AddressSearch {
  return {
    match: chooseGeocodeMatch(query, results, near),
    candidates: results.filter((r) => haversineKm(r, near) <= GEOCODE_MAX_KM),
  };
}
