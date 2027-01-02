import type { GeocodeResult } from "./geocode.ts";
import { GEOCODE_MAX_KM, chooseGeocodeMatch, prepareGeocodeQuery } from "./geocode-match.ts";
import { haversineKm } from "./restaurant.ts";
import { quoteDelivery, type DeliveryZone, type GeoPoint } from "./zones.ts";

/** Margen alrededor del límite de una zona dentro del cual un barrio (sin altura) puede caer de uno u otro lado. */
export const BORDER_KM = 1;

export interface AreaCheckDeps {
  local: GeoPoint;
  zones: readonly DeliveryZone[];
  quoteOptions: { local: GeoPoint; radiusKm: number; costPerKm: number };
  geocode: (query: string, near: GeoPoint, settlementOnly?: boolean) => Promise<GeocodeResult[]>;
}

export type AreaResult =
  | { found: false }
  | {
      found: true;
      place_name: string;
      /** Distancia en línea recta al local, con un decimal. */
      km: number;
      kind: "barrio" | "direccion";
      in_area: boolean;
      /** Cae en una zona sin cargo de envío. */
      free: boolean;
      zone_name: string | null;
      /** Radio (km) de la zona gratis más grande; null si no hay zona gratis de tipo círculo. */
      free_km: number | null;
      /** Radio (km) de la zona más lejana; null si no se puede derivar de las zonas. */
      max_km: number | null;
      /** A menos de BORDER_KM de un límite de zona: sin la altura no se puede asegurar de qué lado cae. */
      near_border: boolean;
    };

const HAS_NUMBER = /\b\d{1,5}\b/;
const HAS_REGION = /buenos aires|\bcaba\b|capital federal|\bgba\b|provincia|\bbs\.?\s?as\b/i;

const circleRadii = (zones: readonly DeliveryZone[], only?: (z: DeliveryZone) => boolean): number[] =>
  zones.filter((z) => z.is_active && z.shape.type === "circle" && (only?.(z) ?? true)).map((z) => (z.shape.type === "circle" ? z.shape.radius_km : 0));

/** Radio (km) de la zona activa más lejana; `null` si alguna zona activa no es un círculo o no hay zonas. */
export function deliveryReachKm(zones: readonly DeliveryZone[]): number | null {
  const active = zones.filter((z) => z.is_active);
  return active.every((z) => z.shape.type === "circle") ? maxOrNull(circleRadii(active)) : null;
}

const maxOrNull = (values: number[]): number | null => (values.length > 0 ? Math.max(...values) : null);

/**
 * Ubica un barrio o una dirección y dice si entra en las zonas de envío. Con altura usa las mismas reglas estrictas que los
 * pedidos; sin altura (un barrio) alcanza el primer resultado razonablemente cerca del local.
 */
export async function checkDeliveryArea(place: string, deps: AreaCheckDeps): Promise<AreaResult> {
  const text = place.replace(/\s+/g, " ").trim();
  if (!text) return { found: false };
  const withRegion = HAS_REGION.test(text) ? text : `${text}, Buenos Aires`;
  const kind = HAS_NUMBER.test(text) ? "direccion" : "barrio";

  let point: GeoPoint | null = null;
  try {
    if (kind === "direccion") {
      const query = prepareGeocodeQuery(withRegion);
      point = query ? chooseGeocodeMatch(query, await deps.geocode(query, deps.local), deps.local) : null;
    } else {
      point = (await deps.geocode(withRegion, deps.local, true)).find((r) => haversineKm(r, deps.local) <= GEOCODE_MAX_KM) ?? null;
    }
  } catch {
    return { found: false };
  }
  if (!point) return { found: false };

  const km = haversineKm(deps.local, point);
  const quote = quoteDelivery(point, deps.zones, deps.quoteOptions);
  const radii = circleRadii(deps.zones);
  return {
    found: true,
    place_name: text.slice(0, 120),
    km: Math.round(km * 10) / 10,
    kind,
    in_area: quote.covered,
    free: quote.covered && quote.fee === 0,
    zone_name: quote.covered ? quote.zone : null,
    free_km: maxOrNull(circleRadii(deps.zones, (z) => z.fee === 0)),
    max_km: maxOrNull(radii),
    near_border: radii.some((r) => Math.abs(km - r) < BORDER_KM),
  };
}
