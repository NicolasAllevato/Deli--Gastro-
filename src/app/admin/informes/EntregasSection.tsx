"use client";

import { useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { MapPin } from "lucide-react";
import {
  ALL_ZONES, ZONE_COLORS, filterPointsByZone, zoneIndex, type DeliveriesMap,
} from "@/lib/reports/deliveries-map";
import type { RangeKey } from "@/lib/reports/range";

// Leaflet toca `window`: se carga solo en el navegador.
const EntregasMap = dynamic(() => import("./EntregasMap"), {
  ssr: false,
  loading: () => <p className="inf-empty" role="status">Cargando mapa...</p>,
});

async function loadDeliveries(range: RangeKey): Promise<DeliveriesMap> {
  const res = await fetch(`/api/admin/reports/entregas?range=${range}`, { cache: "no-store" });
  const json = (await res.json().catch(() => ({}))) as DeliveriesMap & { error?: string };
  if (!res.ok) throw new Error(json.error ?? "No se pudo cargar el mapa de entregas.");
  return json;
}

export function EntregasSection({ range }: { range: RangeKey }) {
  const [data, setData] = useState<DeliveriesMap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zone, setZone] = useState<string>(ALL_ZONES);

  useEffect(() => {
    let cancelled = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setError(null);
    loadDeliveries(range)
      .then((d) => { if (!cancelled) { setData(d); setZone(ALL_ZONES); } })
      .catch((e: unknown) => { if (!cancelled) setError(e instanceof Error ? e.message : "No se pudo cargar el mapa de entregas."); });
    return () => { cancelled = true; };
  }, [range]);

  const visible = useMemo(() => (data ? filterPointsByZone(data.points, zone) : []), [data, zone]);

  return (
    <section className="inf-card" aria-labelledby="inf-entregas-title">
      <div className="inf-card-head">
        <h2 id="inf-entregas-title"><MapPin size={16} aria-hidden className="inline mr-1.5 -mt-0.5" />Mapa de entregas</h2>
        {data && <span>{data.located} en el mapa{data.withoutLocation > 0 ? ` · ${data.withoutLocation} sin ubicación` : ""}</span>}
      </div>
      {error && <p role="alert" className="inf-empty" style={{ color: "var(--inf-bad)" }}>{error}</p>}
      {!data && !error && <p className="inf-empty" role="status">Cargando mapa...</p>}
      {data && (
        <div className="inf-map-body">
          <div className="inf-chips inf-zone-chips" role="group" aria-label="Filtrar por zona">
            <button type="button" className="inf-chip" aria-pressed={zone === ALL_ZONES} onClick={() => setZone(ALL_ZONES)}>
              Todas ({data.located})
            </button>
            {data.zones.map((z) => (
              <button key={z.id} type="button" className="inf-chip" aria-pressed={zone === z.id} onClick={() => setZone(z.id)}>
                <span aria-hidden className={`inf-dot inf-zone-${zoneIndex(data.zones, z.id) % ZONE_COLORS}`} />
                {z.name} ({data.counts[z.id] ?? 0})
              </button>
            ))}
          </div>
          {data.located === 0 ? (
            <p className="inf-empty">No hay entregas con ubicación en este período.</p>
          ) : (
            <EntregasMap zones={data.zones} points={visible} selected={zone} />
          )}
          <p className="inf-map-note">
            {data.outsideZones > 0 && `${data.outsideZones} fuera de toda zona. `}
            {data.withoutLocation > 0 && `${data.withoutLocation} sin ubicación (no se pueden marcar). `}
            {data.truncated && "Se muestran las entregas más recientes. "}
            {data.zones.length === 0 && "No hay zonas de entrega activas."}
          </p>
        </div>
      )}
    </section>
  );
}
