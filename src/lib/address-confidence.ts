/**
 * Confianza en el punto de una dirección (sin I/O, sirve en servidor y navegador). `verified` es true solo cuando /api/geocode
 * encontró una coincidencia única y confiable; si el cliente eligió entre candidatos, es false y el local lo ve como «Ubicación
 * sin confirmar». `null` = no se sabe (pedidos y direcciones anteriores, bot, Fudo): no muestra aviso.
 */
import { geocodeQuery, type AddressForm } from "./client-address.ts";

export const MAP_LABEL_MAX = 200;

/** Lo que se guarda de la confianza de un punto: la etiqueta solo importa cuando no está verificado. */
export interface AddressConfidence {
  verified: boolean;
  mapLabel: string;
}

/** Texto plano y acotado: sin caracteres de control, sin `<` ni `>` y a lo sumo MAP_LABEL_MAX. Idempotente (se firma ya limpio). */
export function cleanMapLabel(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e<>]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAP_LABEL_MAX)
    .trim();
}

/** Etiqueta del mapa para leer en pantalla: sin país ni código postal, y como mucho cuatro partes. */
export function readableMapLabel(raw: unknown): string {
  const parts = cleanMapLabel(raw)
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p && !/^argentina$/i.test(p) && !/^([a-z]\d{4}[a-z]{0,3}|\d{4,5})$/i.test(p));
  return parts.slice(0, 4).join(", ");
}

/** Clave de la búsqueda: mayúsculas, sin tildes ni espacios de más, igual desde el `q` del navegador que desde el form del servidor. */
export const placeKey = (query: string): string =>
  query.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/\s+/g, " ").trim();

const sameSearch = (a: AddressForm, b: AddressForm): boolean => placeKey(geocodeQuery(a)) === placeKey(geocodeQuery(b));

/** Editar una dirección guardada pide firma solo si cambia la calle, la altura, la localidad o el punto respecto de lo guardado. */
export function addressEditNeedsProof(
  saved: { form: AddressForm; lat: number; lng: number },
  patch: { form?: AddressForm; lat?: number; lng?: number },
): boolean {
  if (patch.form === undefined) return false;
  return !sameSearch(saved.form, patch.form) || patch.lat !== saved.lat || patch.lng !== saved.lng;
}

/**
 * ¿El registro de domicilio pasa por el paso «Confirmá tus datos»? Un alta siempre; una edición solo si cambia calle, altura,
 * localidad o punto. Alias, referencias, piso, entre calles y principal se guardan directo.
 */
export function needsAddressConfirmation(
  saved: { form: AddressForm; lat: number; lng: number } | null,
  next: { form: AddressForm; lat: number; lng: number },
): boolean {
  return saved === null || addressEditNeedsProof(saved, next);
}

type OrderLike = { status?: string | null; address_verified?: boolean | number | null };

/** ¿La ubicación del pedido quedó sin confirmar? Solo un `false` explícito: `null` (no se sabe) no avisa. */
export const hasUnconfirmedAddress = (order: Pick<OrderLike, "address_verified">): boolean =>
  order.address_verified === false || order.address_verified === 0;

/** El aviso del tablero, el mapa y el reparto: solo mientras el pedido sigue abierto. */
export const showUnconfirmedNotice = (order: OrderLike): boolean =>
  hasUnconfirmedAddress(order) && order.status !== "Cancelado" && order.status !== "Finalizados";

/** Aviso para lectores de pantalla y tooltips del tablero compacto. */
export function unconfirmedDetail(mapLabel: string | null | undefined): string {
  const label = readableMapLabel(mapLabel);
  return label ? `Ubicación sin confirmar. En el mapa: ${label}` : "Ubicación sin confirmar";
}

/** Enlace al punto exacto en Google Maps (el que tiene el pedido). */
export const mapPointUrl = (lat: number, lng: number): string =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${lat},${lng}`)}`;

/**
 * Columnas de `orders` que se escriben solo cuando la ubicación quedó sin confirmar: un pedido normal (verificado o de
 * confianza desconocida) no depende de que la migración 0044 esté aplicada.
 */
export function unconfirmedOrderColumns(confidence: AddressConfidence | null | undefined): { address_verified?: false; address_map_label?: string | null } {
  if (!confidence || confidence.verified) return {};
  return { address_verified: false, address_map_label: cleanMapLabel(confidence.mapLabel) || null };
}
