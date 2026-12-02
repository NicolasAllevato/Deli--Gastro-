/**
 * Punto de entrega desde el navegador (PWA): al marcar entregado se pide la ubicación una sola vez.
 * Si se niega o falla, la entrega se marca igual, sin punto. Lógica pura con la API inyectable (tests con node:test).
 */

export interface DeliveredPoint {
  lat: number;
  lng: number;
  accuracy: number | null;
}

export type GeoFailure = "denied" | "unavailable" | "timeout" | "unsupported";

export type GeoResult = { point: DeliveredPoint; failure: null } | { point: null; failure: GeoFailure };

/** Subconjunto de `navigator.geolocation` que se usa (permite probarlo sin navegador). */
export interface GeolocationLike {
  getCurrentPosition(
    onSuccess: (p: { coords: { latitude: number; longitude: number; accuracy: number } }) => void,
    onError: (e: { code: number }) => void,
    options?: { enableHighAccuracy?: boolean; timeout?: number; maximumAge?: number },
  ): void;
}

export const GEO_OPTIONS = { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 } as const;
/** Red de seguridad por si el navegador nunca llama a ningún callback (el permiso pendiente no cuenta en `timeout`). */
export const GEO_HARD_TIMEOUT_MS = 15_000;

/** Mismos rangos que valida el servidor (`locationSchema`): un valor fuera de rango se descarta. */
export function sanitizePoint(lat: number, lng: number, accuracy: number): DeliveredPoint | null {
  const okLat = Number.isFinite(lat) && lat >= -90 && lat <= 90;
  const okLng = Number.isFinite(lng) && lng >= -180 && lng <= 180;
  if (!okLat || !okLng) return null;
  const okAcc = Number.isFinite(accuracy) && accuracy >= 0 && accuracy <= 100_000;
  return { lat, lng, accuracy: okAcc ? accuracy : null };
}

const failureFromCode = (code: number): GeoFailure => (code === 1 ? "denied" : code === 3 ? "timeout" : "unavailable");

export function requestBrowserPoint(geo: GeolocationLike | undefined, hardTimeoutMs = GEO_HARD_TIMEOUT_MS): Promise<GeoResult> {
  if (!geo) return Promise.resolve({ point: null, failure: "unsupported" });
  return new Promise<GeoResult>((resolve) => {
    let settled = false;
    const finish = (r: GeoResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(r);
    };
    const timer = setTimeout(() => finish({ point: null, failure: "timeout" }), hardTimeoutMs);
    try {
      geo.getCurrentPosition(
        (p) => {
          const point = sanitizePoint(p.coords.latitude, p.coords.longitude, p.coords.accuracy);
          finish(point ? { point, failure: null } : { point: null, failure: "unavailable" });
        },
        (e) => finish({ point: null, failure: failureFromCode(e.code) }),
        GEO_OPTIONS,
      );
    } catch {
      finish({ point: null, failure: "unavailable" });
    }
  });
}

export const GEO_HINT_KEY = "courier-geo-hint-seen";

/** El aviso suave sale solo la primera vez que no se pudo tomar la ubicación. */
export const shouldShowGeoHint = (failure: GeoFailure | null, alreadySeen: boolean): boolean => failure !== null && !alreadySeen;

export function geoHintText(failure: GeoFailure): string {
  if (failure === "denied") {
    return "Entregaste sin ubicación. Si permitís la ubicación del navegador, el local ve dónde se entregó cada pedido y puede resolver reclamos. Activala en los ajustes del sitio.";
  }
  return "Entregaste sin ubicación porque no pudimos leer tu GPS. Revisá que esté prendido: el local usa el punto de entrega para resolver reclamos.";
}

/** Dirección corta para el diálogo: lo que va antes de la primera coma, recortado. */
export function shortAddress(address: string | null | undefined, max = 40): string {
  const first = (address ?? "").split(",")[0]?.trim() ?? "";
  if (!first) return "";
  return first.length > max ? `${first.slice(0, max - 1).trimEnd()}…` : first;
}

export function confirmDeliveryTitle(orderLabel: string): string {
  return `¿Confirmás la entrega del pedido ${orderLabel}?`;
}

export function confirmDeliveryText(address: string | null | undefined): string {
  const short = shortAddress(address);
  return short ? `Se marca como entregado en ${short}. No se puede deshacer.` : "Se marca como entregado. No se puede deshacer.";
}
