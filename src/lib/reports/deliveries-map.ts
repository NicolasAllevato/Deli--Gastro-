import { deliveredPoint } from "../delivery-metrics.ts";
import { type DeliveredRow } from "../delivered-map.ts";
import { findZoneIn, orderZones, type DeliveryZone, type ZoneShape } from "../zones.ts";

/** Mapa de entregas de Informes: agrupado por zona, filtro y límite. Sin I/O y sin datos de clientes. */

/** Tope de puntos que viajan al navegador. */
export const MAX_DELIVERY_POINTS = 2000;
/** Valor del filtro «Todas». */
export const ALL_ZONES = "todas";
/** Cantidad de colores de zona definidos en informes.css (--inf-zone-N). */
export const ZONE_COLORS = 6;

/** Coordenada redondeada a 3 decimales (~100 m). La zona se calcula antes, con el punto exacto. */
export const coarse = (n: number): number => Math.round(n * 1000) / 1000;

export interface DeliveryPoint {
  lat: number;
  lng: number;
  /** Id de la zona que contiene el punto; null si cae fuera de todas. */
  zone: string | null;
}

export interface MapZone {
  id: string;
  name: string;
  shape: ZoneShape;
}

export interface DeliveriesMap {
  zones: MapZone[];
  points: DeliveryPoint[];
  /** Entregas con ubicación por zona (todas, no solo las que entran en `points`). */
  counts: Record<string, number>;
  total: number;
  located: number;
  withoutLocation: number;
  /** Con ubicación pero fuera de toda zona. */
  outsideZones: number;
  /** Había más puntos que el tope: `points` trae los más recientes. */
  truncated: boolean;
}

/**
 * Entregas ya filtradas por período (más recientes primero) → puntos por zona.
 * Devuelve solo coordenadas, zona y fecha; los pedidos sin ubicación se cuentan aparte.
 */
export function buildDeliveriesMap(
  rows: readonly DeliveredRow[],
  zones: readonly DeliveryZone[],
  limit: number = MAX_DELIVERY_POINTS,
): DeliveriesMap {
  const ordered = orderZones(zones);
  const counts: Record<string, number> = Object.fromEntries(ordered.map((z) => [z.id, 0]));
  const located: DeliveryPoint[] = [];
  for (const row of rows) {
    const p = deliveredPoint(row);
    if (!p) continue;
    const zone = findZoneIn(p, ordered)?.id ?? null;
    if (zone) counts[zone] = (counts[zone] ?? 0) + 1;
    // Redondeado a ~100 m: quien solo ve Informes no debe poder ubicar el domicilio exacto de un cliente.
    located.push({ lat: coarse(p.lat), lng: coarse(p.lng), zone });
  }
  return {
    zones: ordered.map(({ id, name, shape }) => ({ id, name, shape })),
    points: located.slice(0, Math.max(0, limit)),
    counts,
    total: rows.length,
    located: located.length,
    withoutLocation: rows.length - located.length,
    outsideZones: located.filter((p) => p.zone === null).length,
    truncated: located.length > limit,
  };
}

/** Puntos de una zona, o todos con «todas». */
export function filterPointsByZone(points: readonly DeliveryPoint[], zoneId: string): DeliveryPoint[] {
  return zoneId === ALL_ZONES ? [...points] : points.filter((p) => p.zone === zoneId);
}

/** Índice de color estable de una zona (su posición en la lista), o -1 si no está. */
export function zoneIndex(zones: readonly MapZone[], zoneId: string | null): number {
  return zoneId === null ? -1 : zones.findIndex((z) => z.id === zoneId);
}
