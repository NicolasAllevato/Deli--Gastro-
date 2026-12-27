"use client";

import { useEffect, useState } from "react";
import { Expand, Shrink } from "lucide-react";
import { cn } from "@/lib/cn";
import { useMediaQuery } from "@/lib/useMediaQuery";
import { MapContainer, TileLayer, Marker, Polyline, Popup, useMap, useMapEvents } from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { RESTAURANT_LOCATION } from "@/lib/restaurant";
import { formatOrderId } from "@/lib/orders";
import { ZoneLayers } from "@/components/zones/ZoneLayers";
import type { DeliveryZone, GeoPoint } from "@/lib/zones";
import type { EnrichedOrder } from "@/lib/orders-server";
import type { CourierLocation } from "@/lib/courier-location";
import { CHANNEL_MARKER, channelLabel, clusterPoints, deliveredChannel, type DeliveredChannel, type DeliveredItem, type MarkerGroup } from "@/lib/delivered-map";
import { deliveredPoint, deliveryTimes, distanceMeters } from "@/lib/delivery-metrics";
import { showUnconfirmedNotice } from "@/lib/address-confidence";
import { UnconfirmedLocationNotice } from "@/components/admin/UnconfirmedLocationNotice";

// Marcadores como divIcon: no cargan imágenes externas (la CSP limita los orígenes permitidos en img-src).
function dot(color: string, label?: string) {
  return L.divIcon({
    className: "",
    iconSize: [28, 28],
    iconAnchor: [14, 14],
    popupAnchor: [0, -14],
    html: `<span style="display:flex;align-items:center;justify-content:center;width:28px;height:28px;border-radius:9999px;background:${color};color:#fff;font:800 11px sans-serif;border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,.35)">${label ?? ""}</span>`,
  });
}

const STATE_COLOR: Record<string, string> = {
  "En Camino": "#3b82f6",
  "En Preparación": "#eab308",
  Recibidos: "#ef4444",
};

const HOME_ICON = dot("var(--color-brand-orange)", "L");
const COURIER_COLOR = "#16a34a";
const CHANNEL_ICON = Object.fromEntries(
  Object.entries(CHANNEL_MARKER).map(([channel, { color, letter }]) => [channel, dot(color, letter)]),
) as Record<DeliveredChannel, L.DivIcon>;

function initials(name: string): string {
  return name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("") || "R";
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function minutesAgo(iso: string): number {
  return Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
}

interface Props {
  orders: readonly EnrichedOrder[];
  zones?: readonly DeliveryZone[];
  /** Ubicación del local (configurable); por defecto la fija del proyecto. */
  local?: GeoPoint;
  /** Última posición de cada repartidor con entregas en curso. */
  couriers?: readonly CourierLocation[];
  /** Entregas filtradas con punto en el mapa: el del repartidor o el de la dirección. */
  delivered?: readonly DeliveredItem[];
}

/** En móvil el arrastre con un dedo queda deshabilitado (la página sigue scrolleando); se activa al expandir. */
function DragControl({ enabled, layoutKey }: { enabled: boolean; layoutKey: string }) {
  const map = useMap();
  useEffect(() => {
    if (enabled) map.dragging.enable();
    else map.dragging.disable();
  }, [map, enabled]);
  // El alto del contenedor cambia (expandir, móvil/escritorio, rotación): Leaflet debe recalcular su tamaño.
  useEffect(() => {
    const resize = () => requestAnimationFrame(() => map.invalidateSize());
    resize();
    window.addEventListener("orientationchange", resize);
    return () => window.removeEventListener("orientationchange", resize);
  }, [map, layoutKey]);
  return null;
}

export default function MapComponent({ orders, zones = [], local = RESTAURANT_LOCATION, couriers = [], delivered = [] }: Props) {
  const [mounted, setMounted] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const isMobile = useMediaQuery("(max-width: 767px)", false);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMounted(true);
  }, []);

  if (!mounted) return null;

  const located = orders.filter((o) => o.delivery_lat !== null && o.delivery_lng !== null);
  const courierByName = new Map(couriers.map((c) => [c.courierName, c]));

  return (
    <div className="relative w-full h-full rounded-2xl overflow-hidden shadow-[inset_5px_5px_10px_#d1d5db,inset_-5px_-5px_10px_#ffffff]">
      <MapContainer
        center={[local.lat, local.lng]}
        zoom={13}
        scrollWheelZoom
        className={cn("w-full z-0 md:h-[360px] lg:h-[calc(100dvh-16rem)] lg:min-h-[420px]", expanded ? "h-[75dvh]" : "h-[45dvh] min-h-[280px]")}
      >
        <DragControl enabled={!isMobile || expanded} layoutKey={`${isMobile}-${expanded}`} />
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />

        <ZoneLayers zones={zones} />

        <Marker position={[local.lat, local.lng]} icon={HOME_ICON} title={`${RESTAURANT_LOCATION.name} (local)`} alt={`${RESTAURANT_LOCATION.name} (local)`}>
          <Popup><p className="font-bold text-sm">{RESTAURANT_LOCATION.name} (local)</p></Popup>
        </Marker>

        {located.map((order) => {
          const position: [number, number] = [order.delivery_lat!, order.delivery_lng!];
          const color = STATE_COLOR[order.status] ?? "#6b7280";
          return (
            <span key={order.id}>
              {order.status === "En Camino" && (
                <Polyline
                  positions={[courierStart(order, courierByName, local), position]}
                  pathOptions={{ color, weight: 3, dashArray: "6 8", opacity: 0.7 }}
                />
              )}
              <Marker position={position} icon={dot(color)} title={`Pedido ${formatOrderId(order.id)} de ${order.client_name}`} alt={`Pedido ${formatOrderId(order.id)} de ${order.client_name}`}>
                <Popup>
                  <div className="text-sm space-y-0.5">
                    <p className="font-bold text-gray-800">{order.client_name} · {formatOrderId(order.id)}</p>
                    <p className="text-gray-600">{order.status}</p>
                    {order.delivery_address && <p className="text-gray-500">{order.delivery_address}</p>}
                    {showUnconfirmedNotice(order) && <UnconfirmedLocationNotice mapLabel={order.address_map_label} className="mt-1" />}
                    {order.courier_name && <p className="text-gray-500">Repartidor: {order.courier_name}</p>}
                  </div>
                </Popup>
              </Marker>
            </span>
          );
        })}

        <DeliveredLayer delivered={delivered} local={local} />

        {couriers.map((c) => (
          <Marker key={c.courierName} position={[c.lat, c.lng]} icon={dot(COURIER_COLOR, escapeHtml(initials(c.courierName)))} zIndexOffset={1000} title={`Repartidor ${c.courierName}`} alt={`Repartidor ${c.courierName}`}>
            <Popup>
              <div className="text-sm space-y-0.5">
                <p className="font-bold text-gray-800">{c.courierName}</p>
                <p className="text-gray-500">Actualizado hace {minutesAgo(c.updatedAt)} min</p>
                {c.accuracy !== null && <p className="text-gray-500">Precisión ±{Math.round(c.accuracy)} m</p>}
                {(() => {
                  const entregas = orders.filter((o) => o.courier_name === c.courierName && o.status === "En Camino");
                  return entregas.length > 0 && (
                    <p className="text-gray-600">Lleva: {entregas.map((o) => formatOrderId(o.id)).join(", ")}</p>
                  );
                })()}
              </div>
            </Popup>
          </Marker>
        ))}
      </MapContainer>
      {isMobile && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="absolute bottom-3 left-3 z-[400] inline-flex min-h-11 items-center gap-2 rounded-full bg-background px-4 text-xs font-bold text-gray-700 neumorphic"
        >
          {expanded ? <Shrink size={16} aria-hidden /> : <Expand size={16} aria-hidden />}
          {expanded ? "Contraer mapa" : "Expandir mapa"}
        </button>
      )}
      {isMobile && !expanded && (
        <p className="pointer-events-none absolute top-2 left-1/2 z-[400] -translate-x-1/2 rounded-full bg-background px-3 py-1 text-2xs font-medium text-gray-700 neumorphic">
          Usá dos dedos para hacer zoom
        </p>
      )}
    </div>
  );
}

/** Con pocas entregas se ve el recorrido desde el local; con muchas las líneas tapan el mapa. */
const MAX_DELIVERED_LINES = 30;

function DeliveredPopup({ order, point }: { order: DeliveredItem; point: { lat: number; lng: number } }) {
  const times = deliveryTimes(order);
  const offBy =
    order.delivered_lat !== null && order.delivery_lat !== null && order.delivery_lng !== null
      ? distanceMeters(point, { lat: order.delivery_lat, lng: order.delivery_lng })
      : null;
  return (
    <div className="text-sm space-y-0.5">
      <p className="font-bold text-gray-800">Entregado · {order.client_name} · {formatOrderId(order.id)}</p>
      <p className="text-gray-600">Canal: {channelLabel(deliveredChannel(order))}</p>
      {order.delivery_address && <p className="text-gray-500">{order.delivery_address}</p>}
      {order.courier_name && <p className="text-gray-600">Repartidor: {order.courier_name}</p>}
      {times.totalMin !== null && <p className="text-gray-600">Tiempo total: {times.totalMin} min</p>}
      {times.rideMin !== null && <p className="text-gray-600">Viaje: {times.rideMin} min</p>}
      {offBy !== null && <p className="text-gray-500">A {offBy} m de la dirección cargada</p>}
    </div>
  );
}

function DeliveredCluster({ group }: { group: MarkerGroup<DeliveredItem> }) {
  const map = useMap();
  return (
    <Marker
      position={[group.lat, group.lng]}
      icon={dot("#475569", String(group.items.length))}
      title={`${group.items.length} entregas`}
      eventHandlers={{ click: () => map.setView([group.lat, group.lng], map.getZoom() + 2) }}
    />
  );
}

function DeliveredLayer({ delivered, local }: { delivered: readonly DeliveredItem[]; local: GeoPoint }) {
  const map = useMap();
  const [zoom, setZoom] = useState(map.getZoom());
  useMapEvents({ zoomend: () => setZoom(map.getZoom()) });
  const groups = clusterPoints(delivered, deliveredPoint, zoom);
  const withLines = delivered.length <= MAX_DELIVERED_LINES;
  return (
    <>
      {groups.map((group) => {
        const order = group.items[0];
        if (group.items.length > 1 || !order) return <DeliveredCluster key={group.key} group={group} />;
        const point = { lat: group.lat, lng: group.lng };
        return (
          <span key={order.id}>
            {withLines && order.delivery_lat !== null && (
              <Polyline positions={[[local.lat, local.lng], [point.lat, point.lng]]} pathOptions={{ color: "#64748b", weight: 2, opacity: 0.4 }} />
            )}
            <Marker position={[point.lat, point.lng]} icon={CHANNEL_ICON[deliveredChannel(order)]} title={`Entrega ${formatOrderId(order.id)}`} alt={`Entrega ${formatOrderId(order.id)}`}>
              <Popup><DeliveredPopup order={order} point={point} /></Popup>
            </Marker>
          </span>
        );
      })}
    </>
  );
}

/** La línea de un pedido en camino sale del repartidor si sabemos dónde está; si no, del local. */
function courierStart(
  order: EnrichedOrder,
  courierByName: ReadonlyMap<string, CourierLocation>,
  local: GeoPoint,
): [number, number] {
  const courier = order.courier_name ? courierByName.get(order.courier_name) : undefined;
  return courier ? [courier.lat, courier.lng] : [local.lat, local.lng];
}
