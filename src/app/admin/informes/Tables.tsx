import type { ReactNode } from "react";
import { formatMoney } from "@/lib/orders";
import { dayLabel, formatNumber, formatShare, hourRange } from "@/lib/reports/format";
import type { Snapshot } from "./types";

const CHANNEL_LABEL: Record<string, string> = { web: "Web", whatsapp: "WhatsApp", mostrador: "Mostrador", fudo: "Fudo" };

interface TableCardProps {
  title: string;
  aside?: string;
  className?: string;
  children: ReactNode;
}

function TableCard({ title, aside, className, children }: TableCardProps) {
  return (
    <section className={`inf-card ${className ?? ""}`}>
      <div className="inf-card-head"><h2>{title}</h2>{aside && <span>{aside}</span>}</div>
      <div className="inf-scroll">{children}</div>
    </section>
  );
}

const Empty = ({ text }: { text: string }) => <p className="inf-empty">{text}</p>;

/** Barra de proporción dentro de una celda; `value` y `max` en la misma unidad. */
function BarCell({ value, max, label }: { value: number; max: number; label: string }) {
  const pct = max > 0 ? Math.max(3, Math.round((value / max) * 100)) : 0;
  return (
    <td>
      <div className="inf-bar" role="img" aria-label={label}><div style={{ width: `${pct}%` }} /></div>
    </td>
  );
}

export function SalesByDay({ sales }: { sales: Snapshot["sales"] }) {
  const max = Math.max(1, ...sales.groups.map((g) => g.revenue));
  return (
    <TableCard title="Ventas por día" aside="Monto · pedidos · ticket">
      {sales.groups.length === 0 ? <Empty text="No hubo ventas en este período." /> : (
        <table className="inf-table">
          <thead>
            <tr><th>Día</th><th style={{ width: "40%" }}>Ventas</th><th className="n">Monto</th><th className="n">Pedidos</th><th className="n">Ticket</th></tr>
          </thead>
          <tbody>
            {sales.groups.map((g) => (
              <tr key={g.key}>
                <td>{dayLabel(g.key)}</td>
                <BarCell value={g.revenue} max={max} label={`${formatMoney(g.revenue)} el ${dayLabel(g.key)}`} />
                <td className="n">{formatMoney(g.revenue)}</td>
                <td className="n">{g.orders}</td>
                <td className="n">{formatMoney(g.orders > 0 ? Math.round(g.revenue / g.orders) : 0)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr><td>Total</td><td /><td className="n">{formatMoney(sales.revenue)}</td><td className="n">{sales.orders}</td><td className="n">{formatMoney(sales.avgTicket)}</td></tr>
          </tfoot>
        </table>
      )}
    </TableCard>
  );
}

function RankingTable({ title, emptyText, rows, noun }: { title: string; emptyText: string; rows: Snapshot["topProducts"]; noun: string }) {
  return (
    <TableCard title={title}>
      {rows.length === 0 ? <Empty text={emptyText} /> : (
        <table className="inf-table">
          <thead><tr><th className="rank">#</th><th>{noun}</th><th className="n">Unidades</th><th className="n">Monto</th></tr></thead>
          <tbody>
            {rows.map((p, i) => (
              <tr key={p.name}>
                <td className="rank">{i + 1}</td>
                <td>{p.name}</td>
                <td className="n">{p.units}</td>
                <td className="n">{p.revenue > 0 ? formatMoney(p.revenue) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </TableCard>
  );
}

export const TopProducts = ({ rows }: { rows: Snapshot["topProducts"] }) =>
  <RankingTable title="Productos más vendidos" emptyText="Sin datos." rows={rows} noun="Producto" />;

export const TopCombos = ({ rows }: { rows: Snapshot["topProducts"] }) =>
  <RankingTable title="Combos más vendidos" emptyText="Sin combos en este período." rows={rows} noun="Combo" />;

export function Recurring({ rows }: { rows: Snapshot["recurring"] }) {
  return (
    <TableCard title="Clientes recurrentes">
      {rows.length === 0 ? <Empty text="Nadie repitió pedido en este período." /> : (
        <table className="inf-table">
          <thead><tr><th>Cliente</th><th className="n">Pedidos</th><th className="n">Gastó</th></tr></thead>
          <tbody>
            {rows.map((c) => <tr key={c.name}><td>{c.name}</td><td className="n">{c.orders}</td><td className="n">{formatMoney(c.spent)}</td></tr>)}
          </tbody>
        </table>
      )}
    </TableCard>
  );
}

export function NewVsReturningTable({ customers }: { customers: Snapshot["customers"] }) {
  return (
    <TableCard title="Clientes nuevos y de siempre">
      <table className="inf-table">
        <thead><tr><th>Tipo</th><th className="n">Clientes</th><th className="n">Pedidos</th></tr></thead>
        <tbody>
          <tr><td>Nuevos</td><td className="n">{customers.newCustomers}</td><td className="n">{customers.ordersFromNew}</td></tr>
          <tr><td>Ya habían pedido</td><td className="n">{customers.returningCustomers}</td><td className="n">{customers.ordersFromReturning}</td></tr>
        </tbody>
      </table>
    </TableCard>
  );
}

export function ByChannel({ channels, revenue }: { channels: Snapshot["channels"]; revenue: number }) {
  const rows = [...channels].sort((a, b) => b.revenue - a.revenue);
  return (
    <TableCard title="Por canal">
      {rows.length === 0 ? <Empty text="Sin datos." /> : (
        <table className="inf-table">
          <thead><tr><th>Canal</th><th className="n">Pedidos</th><th className="n">Monto</th><th className="n">% ventas</th></tr></thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.key}>
                <td>{CHANNEL_LABEL[c.key] ?? c.key}</td>
                <td className="n">{c.orders}</td>
                <td className="n">{formatMoney(c.revenue)}</td>
                <td className="n">{formatShare(revenue > 0 ? c.revenue / revenue : null)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </TableCard>
  );
}

export function DeliveryTimesTable({ times }: { times: Snapshot["times"] }) {
  const min = (n: number | null) => (n === null ? "—" : `${n} min`);
  return (
    <TableCard title="Tiempos de entrega" aside={`${times.delivered} entregas`}>
      <table className="inf-table">
        <thead><tr><th>Etapa</th><th className="n">Promedio</th></tr></thead>
        <tbody>
          <tr><td>Cocina</td><td className="n">{min(times.avgKitchen)}</td></tr>
          <tr><td>Espera de despacho</td><td className="n">{min(times.avgDispatchWait)}</td></tr>
          <tr><td>En ruta</td><td className="n">{min(times.avgRoute)}</td></tr>
        </tbody>
        <tfoot><tr><td>Total</td><td className="n">{min(times.avgTotal)}</td></tr></tfoot>
      </table>
    </TableCard>
  );
}

export function ReviewsTable({ reviews }: { reviews: Snapshot["reviews"] }) {
  const max = Math.max(1, ...Object.values(reviews.distribution));
  const stars = [5, 4, 3, 2, 1] as const;
  const aside = reviews.average === null ? undefined : `${formatNumber(reviews.average)} de 5 · ${reviews.count} reseñas`;
  return (
    <TableCard title="Reseñas" aside={aside}>
      {reviews.count === 0 ? <Empty text="No hubo reseñas en este período." /> : (
        <table className="inf-table">
          <thead><tr><th>Puntaje</th><th style={{ width: "50%" }}>Reseñas</th><th className="n">Cant.</th></tr></thead>
          <tbody>
            {stars.map((s) => (
              <tr key={s}>
                <td>{s} {s === 1 ? "estrella" : "estrellas"}</td>
                <BarCell value={reviews.distribution[s]} max={max} label={`${reviews.distribution[s]} reseñas de ${s}`} />
                <td className="n">{reviews.distribution[s]}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><td>3 estrellas o menos</td><td /><td className="n">{reviews.lowRated}</td></tr></tfoot>
        </table>
      )}
    </TableCard>
  );
}

export function OrdersByHour({ hourly }: { hourly: Snapshot["indicators"]["hourly"] }) {
  const max = Math.max(1, ...hourly.map((h) => h.orders));
  return (
    <TableCard title="Pedidos por hora" aside="Hora de Buenos Aires">
      {hourly.length === 0 ? <Empty text="Sin pedidos en este período." /> : (
        <table className="inf-table">
          <thead><tr><th>Franja</th><th style={{ width: "50%" }}>Pedidos</th><th className="n">Cant.</th></tr></thead>
          <tbody>
            {hourly.map((h) => (
              <tr key={h.hour}>
                <td>{hourRange(h.hour)}</td>
                <BarCell value={h.orders} max={max} label={`${h.orders} pedidos de ${hourRange(h.hour)}`} />
                <td className="n">{h.orders}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </TableCard>
  );
}
