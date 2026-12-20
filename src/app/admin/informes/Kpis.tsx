import { formatMoney } from "@/lib/orders";
import { absoluteDelta, formatNumber, pctChange, formatShare, hourRange, percentDelta, type Delta } from "@/lib/reports/format";
import type { Snapshot } from "./types";

interface KpiProps {
  label: string;
  value: string;
  hint?: string;
  delta?: Delta | null;
}

function Kpi({ label, value, hint, delta }: KpiProps) {
  const toneClass = delta?.tone === "up" ? "inf-up" : delta?.tone === "down" ? "inf-down" : "";
  return (
    <div className="inf-kpi">
      <p className="inf-kl">{label}</p>
      <p className="inf-kv">{value}</p>
      {delta && <p className={`inf-kh ${toneClass}`}>{delta.text}</p>}
      {hint && <p className="inf-kh">{hint}</p>}
    </div>
  );
}

/** Reparto delivery / take away en porcentajes; «—» si no se pudo clasificar ningún pedido. */
function mixValue(mix: Snapshot["indicators"]["mix"]): { value: string; hint: string } {
  const classified = mix.total - mix.unknown;
  if (classified <= 0) return { value: "—", hint: "Sin modalidad registrada" };
  const pct = (n: number) => Math.round((n / classified) * 100);
  const hint = mix.unknown > 0 ? `${mix.unknown} pedidos sin modalidad` : "del total de pedidos";
  return { value: `${pct(mix.delivery)} / ${pct(mix.pickup)}%`, hint };
}

export function Kpis({ snap }: { snap: Snapshot }) {
  const { sales, times, reviews, customers, indicators: ind } = snap;
  const prev = ind.previous;
  const hasPrev = prev.hasData;
  const mix = mixValue(ind.mix);
  const hasOrders = sales.orders > 0;

  return (
    <section className="inf-card inf-kpis" aria-label="Indicadores">
      <Kpi
        label="Ventas"
        value={formatMoney(sales.revenue)}
        delta={hasPrev ? percentDelta(pctChange(sales.revenue, prev.revenue)) : null}
        hint={hasOrders ? `${formatMoney(ind.avgRevenuePerDay)} por día` : undefined}
      />
      <Kpi
        label="Pedidos"
        value={String(sales.orders)}
        delta={hasPrev ? percentDelta(pctChange(sales.orders, prev.orders)) : null}
        hint={hasOrders ? `${formatNumber(ind.ordersPerDay)} por día` : undefined}
      />
      <Kpi
        label="Ticket promedio"
        value={hasOrders ? formatMoney(sales.avgTicket) : "—"}
        delta={hasPrev && hasOrders ? percentDelta(pctChange(sales.avgTicket, prev.avgTicket)) : null}
      />
      <Kpi label="Envíos cobrados" value={formatMoney(sales.deliveryFees)} hint={`${ind.mix.delivery} pedidos con envío`} />
      {sales.discountedOrders > 0 && (
        <Kpi label="Descuentos" value={formatMoney(sales.discounts)} hint={`${sales.discountedOrders} ${sales.discountedOrders === 1 ? "pedido" : "pedidos"} con descuento`} />
      )}
      <Kpi label="Delivery / Take away" value={mix.value} hint={mix.hint} />
      <Kpi
        label="Clientes nuevos"
        value={String(customers.newCustomers)}
        delta={hasPrev ? absoluteDelta(customers.newCustomers, prev.newCustomers, "", true) : null}
      />
      <Kpi label="Recompra" value={formatShare(ind.repurchase)} hint="pedidos de clientes que ya habían pedido" />
      <Kpi
        label="Tiempo de entrega"
        value={times.avgTotal === null ? "—" : `${times.avgTotal} min`}
        delta={hasPrev ? absoluteDelta(times.avgTotal, prev.avgDeliveryMinutes, "min", false) : null}
        hint={times.delivered > 0 ? `${times.delivered} entregas` : "Sin entregas medidas"}
      />
      <Kpi
        label="Hora pico"
        value={ind.peak ? hourRange(ind.peak.hour) : "—"}
        hint={ind.peak ? `${formatShare(ind.peak.share)} de los pedidos` : undefined}
      />
      <Kpi
        label="Reseñas"
        value={reviews.average === null ? "—" : `${formatNumber(reviews.average)} / 5`}
        hint={reviews.count > 0 ? `${reviews.count} reseñas · ${reviews.lowRated} bajas` : "Sin reseñas"}
      />
      <Kpi
        label="Cancelados"
        value={String(sales.cancelled)}
        hint={`${formatNumber(sales.cancellationRate * 100)}% del total`}
      />
      <Kpi
        label="Pedidos por WhatsApp"
        value={String(ind.whatsapp.orders)}
        hint={ind.whatsapp.revenueShare === null ? undefined : `${formatShare(ind.whatsapp.revenueShare)} de las ventas`}
      />
    </section>
  );
}
