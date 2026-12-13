/**
 * Firma de los puntos que devuelve /api/geocode. El navegador manda lat/lng al crear un pedido o guardar una dirección; sin firma
 * podría escribir una calle lejana con el punto al lado del local. El servidor firma (búsqueda, lat, lng, confianza y etiqueta) al geocodificar y la
 * verifica al recibir la dirección, sin estado y sin volver a consultar el mapa.
 *
 * Sin vencimiento a propósito: la ubicación de una dirección no cambia, y una firma vieja solo sirve para ese mismo punto exacto.
 * Secreto: BETTER_AUTH_SECRET (obligatorio, >= 32 caracteres, Worker secret). Sin él no se firma ni se acepta nada.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { addressEditNeedsProof, cleanMapLabel, placeKey, type AddressConfidence } from "./address-confidence.ts";
import { geocodeQuery, type AddressForm, type AddressSearch } from "./client-address.ts";
import { isDemoMode } from "./demo/mode.ts";

export { addressEditNeedsProof, placeKey };

/** v2: la firma cubre también la confianza (`verified`) y la etiqueta del punto; una pestaña con firma v1 busca de nuevo. */
const DOMAIN = "place-proof:v2";
const MIN_SECRET_LENGTH = 32;

export const ADDRESS_UNVERIFIED = {
  error: "Volvé a buscar tu dirección en el mapa para confirmar la ubicación.",
  code: "address_unverified",
} as const;

/** Lo que el servidor afirma de un punto: `verified` solo es true para la coincidencia única y confiable. */
export interface PlaceClaim {
  verified: boolean;
  label: string;
}

export const placeProofSecret = (env: Record<string, string | undefined> = process.env): string | null => {
  const secret = env.BETTER_AUTH_SECRET?.trim();
  return secret && secret.length >= MIN_SECRET_LENGTH ? secret : null;
};

const mac = (secret: string, query: string, lat: number, lng: number, claim: PlaceClaim): Buffer =>
  createHmac("sha256", secret)
    .update(JSON.stringify([DOMAIN, placeKey(query), lat, lng, claim.verified ? 1 : 0, cleanMapLabel(claim.label)]))
    .digest();

/** Firma un punto geocodificado. Lanza si no hay secreto: no se entrega un punto sin firma válida. */
export function signPlace(secret: string | null, query: string, lat: number, lng: number, claim: PlaceClaim): string {
  if (!secret) throw new Error("Falta BETTER_AUTH_SECRET (>= 32 caracteres) para firmar ubicaciones.");
  return mac(secret, query, lat, lng, claim).toString("hex");
}

export function checkPlace(secret: string | null, query: string, lat: number, lng: number, claim: PlaceClaim, proof: unknown): boolean {
  if (!secret || typeof proof !== "string" || !Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  const expected = mac(secret, query, lat, lng, claim);
  const got = Buffer.from(proof, "hex");
  return got.length === expected.length && timingSafeEqual(got, expected);
}

/** Firma con el secreto del servidor un punto devuelto para la búsqueda `query`. */
export const signGeocoded = (query: string, point: { lat: number; lng: number }, claim: PlaceClaim): string =>
  signPlace(placeProofSecret(), query, point.lat, point.lng, claim);

export type ResolvedPlace = { ok: true; confidence: AddressConfidence } | { ok: false };

/**
 * Confianza de un punto que llega del navegador. Sale de la firma, nunca de lo que el cliente declare: `verified` y la etiqueta solo
 * se creen si la firma (de ESTA calle, altura y localidad, ESTE punto, esa confianza y esa etiqueta) corresponde. Un `verified: true`
 * sin la firma de un `match` no pasa. El modo demo (solo existe fuera de producción) elige direcciones de ejemplo en el navegador,
 * sin relación con el formulario: ahí se toma lo declarado, con `verified` en true salvo que diga false.
 */
export function resolvePlace(
  form: AddressForm | undefined,
  point: { lat: number; lng: number },
  proof: unknown,
  declared: { verified?: boolean; mapLabel?: string },
): ResolvedPlace {
  const mapLabel = cleanMapLabel(declared.mapLabel);
  if (isDemoMode()) return { ok: true, confidence: { verified: declared.verified !== false, mapLabel } };
  if (!form) return { ok: false };
  // Omitir `verified` se toma como false: es el lado seguro, y una firma de coincidencia única no coincide con ese reclamo.
  const claim: PlaceClaim = { verified: declared.verified === true, label: mapLabel };
  if (!checkPlace(placeProofSecret(), geocodeQuery(form), point.lat, point.lng, claim, proof)) return { ok: false };
  return { ok: true, confidence: { verified: claim.verified, mapLabel } };
}

export interface SignedPlace {
  label: string;
  lat: number;
  lng: number;
  verified: boolean;
  proof: string;
}

/**
 * Firma el resultado de una búsqueda para el navegador. `verified` es true solo para la coincidencia única (`match`); si ese mismo
 * punto aparece también entre los candidatos, va como verificado. Los demás candidatos van sin verificar.
 */
export function signSearch(query: string, found: AddressSearch): { match: SignedPlace | null; candidates: SignedPlace[] } {
  const signed = (p: { label: string; lat: number; lng: number }): SignedPlace => {
    const verified = found.match !== null && p.lat === found.match.lat && p.lng === found.match.lng;
    const label = cleanMapLabel(p.label);
    return { ...p, label, verified, proof: signGeocoded(query, p, { verified, label }) };
  };
  return { match: found.match && signed(found.match), candidates: found.candidates.map(signed) };
}
