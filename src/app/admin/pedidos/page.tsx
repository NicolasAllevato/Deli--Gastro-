export const dynamic = "force-dynamic";

import Link from "next/link";
import { Eye, Tag } from "lucide-react";
import { createAdminClient } from "@/utils/db/admin";
import { listOrdersPage, type EnrichedOrder } from "@/lib/orders-server";
import { fudoOriginLabel, fudoSourceBadge } from "@/lib/fudo/origin";
import { formatMoney, formatOrderId } from "@/lib/orders";
import { Badge } from "@/components/ui/Badge";
import { buttonClasses } from "@/lib/buttonClasses";
import { cn } from "@/lib/cn";
import type { OrderStatus } from "@/types/database";
import { formatDateTimeAR } from "@/lib/time-ar";
import { describeScheduledBadge } from "@/lib/scheduling";
import { requireTabPage } from "@/lib/auth/require-tab-page";

const STATUS_TONE: Record<string, "green" | "red" | "yellow" | "blue" | "orange"> = {
  Finalizados:      "green",
  Cancelado:        "red",
  "En Preparación": "yellow",
  Recibidos:        "blue",
  "En Camino":      "orange",
};

const FILTERS: ReadonlyArray<{ label: string; value: OrderStatus | "todos" }> = [
  { label: "Todos", value: "todos" },
  { label: "Recibidos", value: "Recibidos" },
  { label: "En preparación", value: "En Preparación" },
  { label: "En camino", value: "En Camino" },
  { label: "Finalizados", value: "Finalizados" },
  { label: "Cancelados", value: "Cancelado" },
];

function formatDateTime(iso: string) {
  return formatDateTimeAR(iso, {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const PAGE_SIZE = 35;

const CHANNEL_LABEL: Record<string, string> = { web: "Web", whatsapp: "WhatsApp", mostrador: "Mostrador" };

/** Etiqueta del canal: PedidosYa/Rappi/Morfy/Fudo (con tipo de venta) o el canal propio de la app. */
function ChannelTag({ order }: { order: EnrichedOrder }) {
  const fudo = fudoOriginLabel(order);
  const label = fudo ?? CHANNEL_LABEL[order.channel] ?? order.channel;
  const cls = fudo ? fudoSourceBadge(order.fudo_source) : "badge-green";
  return (
    <span className={cn(cls, "inline-block px-2 py-0.5 rounded-full text-2xs font-bold whitespace-nowrap")} title={order.fudo_payment ?? undefined}>
      {label}
    </span>
  );
}

/** Marca discreta junto al total cuando la venta tuvo descuento. */
function DiscountMark({ order }: { order: EnrichedOrder }) {
  if (order.discount <= 0) return null;
  return (
    <span
      className="inline-flex items-center gap-1 text-2xs font-bold text-gray-500 whitespace-nowrap"
      title={order.discount_label ? `Descuento ${order.discount_label}` : "Descuento"}
    >
      <Tag className="w-3 h-3" aria-hidden />
      Desc. -{formatMoney(order.discount)}
    </span>
  );
}

/** Fudo y el mostrador dejan el nombre vacío, en «0» o como «Sin Nombre - …»: se muestra «Sin nombre». */
function clientLabel(name: string): { text: string; anonymous: boolean } {
  const trimmed = name.trim();
  const anonymous = trimmed === "" || trimmed === "0" || /^sin nombre/i.test(trimmed);
  return { text: anonymous ? "Sin nombre" : trimmed, anonymous };
}

function Pagination({ label, filter, page, pages }: { label: string; filter: string; page: number; pages: number }) {
  if (pages <= 1) return null;
  return (
    <nav aria-label={label} className="flex items-center justify-center gap-3">
      {page > 1 ? (
        <Link href={pageHref(filter, page - 1)} className={buttonClasses("secondary", "sm")}>
          Anterior
        </Link>
      ) : null}
      <span className="text-xs font-bold text-gray-500">
        Página {page} de {pages}
      </span>
      {page < pages ? (
        <Link href={pageHref(filter, page + 1)} className={buttonClasses("secondary", "sm")}>
          Siguiente
        </Link>
      ) : null}
    </nav>
  );
}

function pageHref(filter: string, page: number): string {
  const params = new URLSearchParams();
  if (filter !== "todos") params.set("estado", filter);
  if (page > 1) params.set("pagina", String(page));
  const q = params.toString();
  return q ? `/admin/pedidos?${q}` : "/admin/pedidos";
}

export default async function PedidosPage({ searchParams }: { searchParams: Promise<{ estado?: string; pagina?: string }> }) {
  await requireTabPage("/admin/pedidos");
  const { estado, pagina } = await searchParams;
  const filter = FILTERS.find((f) => f.value === estado)?.value ?? "todos";
  const page = Math.max(1, Number.parseInt(pagina ?? "1", 10) || 1);

  const { orders: pedidos, total } = await listOrdersPage(createAdminClient(), {
    status: filter === "todos" ? undefined : filter,
    page,
    pageSize: PAGE_SIZE,
  });
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="font-headline font-black text-lg md:text-xl text-gray-800 tracking-tight">
            Gestión de Pedidos
          </h2>
          <p className="text-gray-500 text-xs mt-0.5">
            Historial completo de órdenes — {total} registro{total !== 1 ? "s" : ""}
            {pages > 1 ? ` · página ${page} de ${pages}` : ""}
          </p>
        </div>
      </div>

      <Pagination label="Páginas del historial (arriba)" filter={filter} page={page} pages={pages} />

      <nav aria-label="Filtrar por estado" className="flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <Link
            key={f.value}
            href={pageHref(f.value, 1)}
            aria-current={filter === f.value ? "page" : undefined}
            className={cn(
              "px-4 py-2 rounded-full text-xs font-bold transition-ui",
              filter === f.value
                ? "bg-brand-orange text-white shadow-[0_3px_8px_color-mix(in_srgb,var(--color-brand-orange)_30%,transparent)]"
                : "neumorphic text-gray-600 neumorphic-hover",
            )}
          >
            {f.label}
          </Link>
        ))}
      </nav>

      {pedidos.length === 0 ? (
        <div className="neumorphic rounded-2xl p-10 text-center">
          <p className="text-gray-500 text-sm font-medium">No hay pedidos para mostrar</p>
          <p className="text-gray-400 text-xs mt-1">
            Los pedidos de los clientes y los creados desde el tablero aparecerán aquí.
          </p>
        </div>
      ) : (
        <>
        <ul className="xl:hidden md:grid md:grid-cols-2 flex flex-col gap-2 max-h-[70dvh] overflow-y-auto pr-1" aria-label="Pedidos">
          {pedidos.map((pedido) => (
            <li key={pedido.id} className="neumorphic rounded-2xl p-4 flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-sm font-headline tabular-nums tracking-wide text-gray-700">{formatOrderId(pedido.id)}</span>
                <Badge tone={STATUS_TONE[pedido.status] ?? "blue"}>{pedido.status}</Badge>
              </div>
              <p className="text-sm font-medium text-gray-700 truncate">{clientLabel(pedido.client_name).text}</p>
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs text-gray-500">
                <span>{formatDateTime(pedido.created_at)}</span>
                {pedido.scheduled_for && <span className="font-bold text-brand-orange">Programado {describeScheduledBadge(pedido.scheduled_for, new Date(pedido.created_at))}</span>}
                <ChannelTag order={pedido} />
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="flex flex-wrap items-center gap-x-2">
                  <span className="text-sm font-bold text-brand-orange">{formatMoney(pedido.total)}</span>
                  <DiscountMark order={pedido} />
                </span>
                <Link
                  href={`/admin/pedidos/${pedido.id}`}
                  aria-label={`Ver pedido ${formatOrderId(pedido.id)}`}
                  className={cn(buttonClasses("secondary", "sm"), "gap-1.5 min-h-11")}
                >
                  <Eye className="w-3.5 h-3.5" aria-hidden />
                  Ver
                </Link>
              </div>
            </li>
          ))}
        </ul>
        <div className="hidden xl:block neumorphic rounded-2xl overflow-hidden">
          <div className="overflow-x-auto max-h-[calc(100dvh-16rem)] overflow-y-auto">
            <table className="w-full text-left border-collapse">
              <thead className="sticky top-0 z-10 bg-[var(--app-bg)]">
                <tr className="border-b border-gray-200 text-gray-500">
                  <th scope="col" className="px-3 2xl:px-5 py-3.5 text-2xs font-bold uppercase tracking-widest whitespace-nowrap">ID Pedido</th>
                  <th scope="col" className="px-3 2xl:px-5 py-3.5 text-2xs font-bold uppercase tracking-widest whitespace-nowrap">Fecha</th>
                  <th scope="col" className="px-3 2xl:px-5 py-3.5 text-2xs font-bold uppercase tracking-widest whitespace-nowrap">Canal</th>
                  <th scope="col" className="px-3 2xl:px-5 py-3.5 text-2xs font-bold uppercase tracking-widest whitespace-nowrap">Cliente</th>
                  <th scope="col" className="px-3 2xl:px-5 py-3.5 text-2xs font-bold uppercase tracking-widest whitespace-nowrap">Items</th>
                  <th scope="col" className="px-3 2xl:px-5 py-3.5 text-2xs font-bold uppercase tracking-widest whitespace-nowrap">Total</th>
                  <th scope="col" className="px-3 2xl:px-5 py-3.5 text-2xs font-bold uppercase tracking-widest whitespace-nowrap">Estado</th>
                  <th scope="col" className="px-3 2xl:px-5 py-3.5 text-2xs font-bold uppercase tracking-widest whitespace-nowrap">Acciones</th>
                </tr>
              </thead>
              <tbody className="text-gray-700">
                {pedidos.map((pedido) => (
                  <tr
                    key={pedido.id}
                    className="border-b border-gray-100 hover:bg-white/30 transition-colors"
                  >
                    <td className="px-3 2xl:px-5 py-2.5 font-bold text-sm font-headline tabular-nums tracking-wide text-gray-700">
                      {formatOrderId(pedido.id)}
                    </td>
                    <td className="px-3 2xl:px-5 py-2.5 text-sm text-gray-500 whitespace-nowrap">
                      {formatDateTime(pedido.created_at)}
                      {pedido.scheduled_for && (
                        <span className="block text-2xs font-bold text-brand-orange">Programado {describeScheduledBadge(pedido.scheduled_for, new Date(pedido.created_at))}</span>
                      )}
                    </td>
                    <td className="px-3 2xl:px-5 py-2.5">
                      <ChannelTag order={pedido} />
                    </td>
                    <td className="px-3 2xl:px-5 py-2.5 text-sm font-medium text-gray-600 max-w-[14rem] truncate" title={pedido.client_name}>
                      {(() => {
                        const c = clientLabel(pedido.client_name);
                        return c.anonymous ? <span className="text-gray-500 italic">{c.text}</span> : c.text;
                      })()}
                    </td>
                    <td className="px-3 2xl:px-5 py-2.5 text-sm text-gray-600 max-w-[180px] 2xl:max-w-[260px] truncate">
                      {pedido.items_desc}
                    </td>
                    <td className="px-3 2xl:px-5 py-2.5 text-sm font-bold text-brand-orange">
                      {formatMoney(pedido.total)}
                      {pedido.discount > 0 && <span className="block font-normal"><DiscountMark order={pedido} /></span>}
                    </td>
                    <td className="px-3 2xl:px-5 py-2.5">
                      <Badge tone={STATUS_TONE[pedido.status] ?? "blue"}>
                        {pedido.status}
                      </Badge>
                    </td>
                    <td className="px-3 2xl:px-5 py-2.5">
                      <Link
                        href={`/admin/pedidos/${pedido.id}`}
                        className={cn(buttonClasses("secondary", "sm"), "gap-1.5")}
                      >
                        <Eye className="w-3.5 h-3.5" />
                        Ver
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        </>
      )}

      <Pagination label="Páginas del historial" filter={filter} page={page} pages={pages} />
    </div>
  );
}
