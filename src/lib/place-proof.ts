/**
 * Firma de los puntos que devuelve /api/geocode. El navegador manda lat/lng al crear un pedido o guardar una dirección; sin firma
 * podría escribir una calle lejana con el punto al lado del local. El servidor firma (búsqueda, lat, lng) al geocodificar y la
 * verifica al recibir la dirección, sin estado y sin volver a consultar el mapa.
 *
 * Sin vencimiento a propósito: la ubicación de una dirección no cambia, y una firma vieja solo sirve para ese mismo punto exacto.
 * Secreto: BETTER_AUTH_SECRET (obligatorio, >= 32 caracteres, Worker secret). Sin él no se firma ni se acepta nada.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { geocodeQuery, type AddressForm } from "./client-address.ts";
import { isDemoMode } from "./demo/mode.ts";

const DOMAIN = "place-proof:v1";
const MIN_SECRET_LENGTH = 32;

export const ADDRESS_UNVERIFIED = {
  error: "Volvé a buscar tu dirección en el mapa para confirmar la ubicación.",
  code: "address_unverified",
} as const;

/** Clave de la búsqueda: mayúsculas, sin tildes ni espacios de más, igual desde el `q` del navegador que desde el form del servidor. */
export const placeKey = (query: string): string =>
  query.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/\s+/g, " ").trim();

export const placeProofSecret = (env: Record<string, string | undefined> = process.env): string | null => {
  const secret = env.BETTER_AUTH_SECRET?.trim();
  return secret && secret.length >= MIN_SECRET_LENGTH ? secret : null;
};

const mac = (secret: string, query: string, lat: number, lng: number): Buffer =>
  createHmac("sha256", secret).update(JSON.stringify([DOMAIN, placeKey(query), lat, lng])).digest();

/** Firma un punto geocodificado. Lanza si no hay secreto: no se entrega un punto sin firma válida. */
export function signPlace(secret: string | null, query: string, lat: number, lng: number): string {
  if (!secret) throw new Error("Falta BETTER_AUTH_SECRET (>= 32 caracteres) para firmar ubicaciones.");
  return mac(secret, query, lat, lng).toString("hex");
}

export function checkPlace(secret: string | null, query: string, lat: number, lng: number, proof: unknown): boolean {
  if (!secret || typeof proof !== "string" || !Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  const expected = mac(secret, query, lat, lng);
  const got = Buffer.from(proof, "hex");
  return got.length === expected.length && timingSafeEqual(got, expected);
}

/** Firma con el secreto del servidor un punto devuelto para la búsqueda `query`. */
export const signGeocoded = (query: string, point: { lat: number; lng: number }): string =>
  signPlace(placeProofSecret(), query, point.lat, point.lng);

/**
 * ¿El punto salió de /api/geocode para ESTA dirección (calle, altura y localidad)? Único lugar donde se omite la verificación:
 * el modo demo (solo existe fuera de producción) elige direcciones de ejemplo en el navegador, sin relación con el formulario.
 */
export function isPlaceVerified(form: AddressForm | undefined, point: { lat: number; lng: number }, proof: unknown): boolean {
  if (isDemoMode()) return true;
  if (!form) return false;
  return checkPlace(placeProofSecret(), geocodeQuery(form), point.lat, point.lng, proof);
}

const sameSearch = (a: AddressForm, b: AddressForm): boolean => placeKey(geocodeQuery(a)) === placeKey(geocodeQuery(b));

/** Editar una dirección guardada pide firma solo si cambia la calle, la altura, la localidad o el punto respecto de lo guardado. */
export function addressEditNeedsProof(
  saved: { form: AddressForm; lat: number; lng: number },
  patch: { form?: AddressForm; lat?: number; lng?: number },
): boolean {
  if (patch.form === undefined) return false;
  return !sameSearch(saved.form, patch.form) || patch.lat !== saved.lat || patch.lng !== saved.lng;
}
