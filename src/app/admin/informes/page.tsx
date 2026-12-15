"use client";

import { useCallback, useEffect, useState } from "react";
import { BarChart3, Download, Users } from "lucide-react";
import { GoogleReviewsCard } from "./GoogleReviewsCard";
import { hasCapability } from "@/lib/auth/permissions";
import { useAdminAccess } from "../_components/AdminAccess";
import { RANGE_KEYS, RANGE_LABELS, type RangeKey } from "@/lib/reports/range";
import { AnalystChat } from "./AnalystChat";
import { EntregasSection } from "./EntregasSection";
import { Kpis } from "./Kpis";
import {
  ByChannel, DeliveryTimesTable, NewVsReturningTable, OrdersByHour, Recurring, ReviewsTable, SalesByDay, TopCombos, TopProducts,
} from "./Tables";
import type { Snapshot } from "./types";

async function loadSnapshot(range: RangeKey): Promise<Snapshot> {
  const res = await fetch(`/api/admin/reports?range=${range}`, { cache: "no-store" });
  const json = (await res.json().catch(() => ({}))) as Snapshot & { error?: string };
  if (!res.ok) throw new Error(json.error ?? "No se pudo cargar el informe.");
  return json;
}

export default function InformesPage() {
  const canExportClients = hasCapability(useAdminAccess(), "exportar_clientes");
  const [range, setRange] = useState<RangeKey>("last_7_days");
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (key: RangeKey) => {
    setError(null);
    try {
      setSnap(await loadSnapshot(key));
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No se pudo cargar el informe.");
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(range);
  }, [range, load]);

  return (
    <div className="inf-theme space-y-5 w-full pb-10">
      <header className="flex flex-wrap items-center gap-3 pb-4" style={{ borderBottom: "1px solid var(--inf-border)" }}>
        <div className="w-10 h-10 rounded-full flex items-center justify-center" style={{ background: "var(--inf-surface-2)", color: "var(--inf-accent)" }}>
          <BarChart3 size={20} aria-hidden />
        </div>
        <div className="mr-auto">
          <h2 className="font-headline font-black text-lg md:text-xl text-gray-800 tracking-tight">Informes</h2>
          <p className="text-xs mt-0.5 font-medium" style={{ color: "var(--inf-muted)" }}>Ventas, pedidos y clientes del período.</p>
        </div>
        <label htmlFor="range" className="sr-only">Período</label>
        <select id="range" className="inf-select" value={range} onChange={(e) => setRange(e.target.value as RangeKey)}>
          {RANGE_KEYS.map((key) => <option key={key} value={key}>{RANGE_LABELS[key]}</option>)}
        </select>
        <a className="inf-btn" href={`/api/admin/reports/export?range=${range}`} download>
          <Download size={14} aria-hidden /> CSV
        </a>
        {canExportClients && (
          <a className="inf-btn" href={`/api/admin/clients/export?range=${range}`} download>
            <Users size={14} aria-hidden /> Exportar clientes
          </a>
        )}
      </header>

      {error && <p role="alert" className="text-xs font-bold px-3 py-2 rounded-lg border" style={{ color: "var(--inf-bad)", borderColor: "var(--inf-bad)" }}>{error}</p>}

      {snap && (snap.truncated || snap.historyTruncated) && (
        <p role="status" className="text-xs font-bold px-3 py-2 rounded-lg border" style={{ color: "var(--inf-muted)", borderColor: "var(--inf-border)" }}>
          {snap.truncated
            ? "Hay más pedidos de los que se pueden leer de una vez: los números son un mínimo."
            : "El historial de clientes quedó incompleto: «nuevos vs recurrentes» puede mostrar de más a los nuevos."}
        </p>
      )}

      <div className="inf-top">
        <AnalystChat />
        {snap ? <Kpis snap={snap} /> : !error && <p className="inf-empty" role="status">Cargando indicadores...</p>}
      </div>


      {snap && (
        <>
          <SalesByDay sales={snap.sales} />
          <EntregasSection range={range} />
          <div className="inf-grid">
            <TopProducts rows={snap.topProducts} />
            <TopCombos rows={snap.topCombos ?? []} />
            <ByChannel channels={snap.channels} revenue={snap.sales.revenue} />
            <Recurring rows={snap.recurring} />
            <NewVsReturningTable customers={snap.customers} />
            <DeliveryTimesTable times={snap.times} />
            <OrdersByHour hourly={snap.indicators.hourly} />
            <ReviewsTable reviews={snap.reviews} />
          </div>
        </>
      )}

      <GoogleReviewsCard />
    </div>
  );
}
