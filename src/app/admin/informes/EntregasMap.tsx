"use client";

import { useEffect } from "react";
import { Circle, CircleMarker, MapContainer, Polygon, TileLayer, Tooltip, useMap } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { RESTAURANT_LOCATION } from "@/lib/restaurant";
import { ALL_ZONES, ZONE_COLORS, zoneIndex, type DeliveryPoint, type MapZone } from "@/lib/reports/deliveries-map";

interface Props {
  zones: readonly MapZone[];
  points: readonly DeliveryPoint[];
  /** Zona elegida; las demás zonas no se dibujan. */
  selected: string;
}

const zoneClass = (index: number) => (index < 0 ? "inf-zone-none" : `inf-zone-${index % ZONE_COLORS}`);

/** Encuadra la vista en lo que se ve: puntos y zonas visibles. */
function FitView({ zones, points }: { zones: readonly MapZone[]; points: readonly DeliveryPoint[] }) {
  const map = useMap();
  useEffect(() => {
    const latlngs: L.LatLngTuple[] = points.map((p) => [p.lat, p.lng]);
    for (const z of zones) {
      if (z.shape.type === "polygon") z.shape.points.forEach(([lat, lng]) => latlngs.push([lat, lng]));
      else {
        const dLat = z.shape.radius_km / 111;
        const dLng = dLat / Math.max(0.2, Math.cos((z.shape.lat * Math.PI) / 180));
        latlngs.push([z.shape.lat - dLat, z.shape.lng - dLng], [z.shape.lat + dLat, z.shape.lng + dLng]);
      }
    }
    if (latlngs.length > 0) map.fitBounds(L.latLngBounds(latlngs), { padding: [24, 24], maxZoom: 15 });
  }, [map, zones, points]);
  return null;
}

export default function EntregasMap({ zones, points, selected }: Props) {
  const visibleZones = selected === ALL_ZONES ? zones : zones.filter((z) => z.id === selected);
  return (
    <MapContainer
      center={[RESTAURANT_LOCATION.lat, RESTAURANT_LOCATION.lng]}
      zoom={12}
      scrollWheelZoom={false}
      className="inf-map"
      aria-label="Mapa de entregas por zona"
    >
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
      />
      <FitView zones={visibleZones} points={points} />
      {visibleZones.map((zone) => {
        const className = `inf-zone ${zoneClass(zoneIndex(zones, zone.id))}`;
        const tip = <Tooltip sticky>{zone.name}</Tooltip>;
        return zone.shape.type === "circle" ? (
          <Circle key={zone.id} center={[zone.shape.lat, zone.shape.lng]} radius={zone.shape.radius_km * 1000} pathOptions={{ className, weight: 2, fillOpacity: 0.12 }}>
            {tip}
          </Circle>
        ) : (
          <Polygon key={zone.id} positions={zone.shape.points.map(([lat, lng]) => [lat, lng] as [number, number])} pathOptions={{ className, weight: 2, fillOpacity: 0.12 }}>
            {tip}
          </Polygon>
        );
      })}
      {points.map((p, i) => (
        <CircleMarker key={`${p.at}-${i}`} center={[p.lat, p.lng]} radius={5} pathOptions={{ className: `inf-pt ${zoneClass(zoneIndex(zones, p.zone))}`, weight: 1, fillOpacity: 0.85 }} />
      ))}
    </MapContainer>
  );
}
