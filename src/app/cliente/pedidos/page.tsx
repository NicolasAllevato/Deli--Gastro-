export const dynamic = 'force-dynamic';

import Link from "next/link";
import { CalendarClock, Clock, CheckCircle, XCircle, ChevronRight, ShoppingBag, ArrowRight, Sparkles } from "lucide-react";
import { requireClientPage } from "@/lib/auth/clientPage";
import { formatOrderId, pointsForTotal } from "@/lib/orders";
import { numberConfig, readConfig } from "@/lib/orders-server";
import { clientEarnedByOrder, clientOrders, clientReviewedOrderIds, orFallback } from "@/lib/client-reads";
import { statusLabelFor } from "@/lib/fulfillment";
import { TRACKING_STEPS } from "@/lib/orders";
import { formatDateAR } from "@/lib/time-ar";
import { describeScheduled } from "@/lib/scheduling";

const ESTADO_CONFIG: Record<string, { icon: React.ReactNode; classes: string }> = {
  Finalizados:      { icon: <CheckCircle size={12} />, classes: "badge-green" },
  Cancelado:        { icon: <XCircle size={12} />,    classes: "badge-red" },
  "En Preparación": { icon: <Clock size={12} />,      classes: "badge-blue" },
  Recibidos:        { icon: <Clock size={12} />,      classes: "badge-yellow" },
  "En Camino":      { icon: <Clock size={12} />,      classes: "badge-orange" },
};

const DELIVERED_LABEL = TRACKING_STEPS.find((s) => s.status === "Finalizados")?.label;

function formatDate(iso: string) {
  return formatDateAR(iso, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

/** Puntos del pedido: los sumados si ya se acreditaron; los que va a sumar si sigue en curso. */
function OrderPoints({ status, earned, upcoming }: { status: string; earned?: number; upcoming: number }) {
  if (status === "Cancelado") return null;
  if (earned) {
    return (
      <p className="inline-flex items-center gap-1.5 self-start rounded-full badge-orange px-2.5 py-1 text-2xs font-bold">
        <Sparkles size={12} aria-hidden /> Sumaste {earned.toLocaleString("es-AR")} puntos
      </p>
    );
  }
  if (status === "Finalizados" || upcoming <= 0) return null;
  return (
    <p className="inline-flex items-center gap-1.5 self-start text-2xs font-bold text-gray-500">
      <Sparkles size={12} aria-hidden /> Vas a sumar {upcoming.toLocaleString("es-AR")} puntos al recibirlo
    </p>
  );
}

/**
 * Hora programada de los pedidos propios (id → ISO). Va aparte de `clientOrders` a propósito: así el listado no depende
 * de que la columna exista (migración 0036) y, si la lectura falla, simplemente no se muestra la hora.
 */
async function scheduledByOrder(db: Awaited<ReturnType<typeof requireClientPage>>["db"], clientId: string): Promise<Map<string, string>> {
  try {
    const { data, error } = await db.from("orders").select("id, scheduled_for").eq("client_id", clientId).order("created_at", { ascending: false }).limit(50);
    if (error) return new Map();
    return new Map((data ?? []).flatMap(({ id, scheduled_for }) => (scheduled_for ? [[String(id), String(scheduled_for)] as [string, string]] : [])));
  } catch {
    return new Map();
  }
}

export default async function ClientePedidosPage() {
  const { user, client, db } = await requireClientPage();
  const ctx = client ? { db, userId: user.id, clientId: client.id } : null;

  // Pedidos, reseñados y puntos acreditados por pedido.
  const [pedidos, reviewed, earned] = ctx
    ? await Promise.all([
        // Igual que antes: si una consulta falla, la página muestra vacío en vez de romperse.
        orFallback(clientOrders(ctx), []),
        orFallback(clientReviewedOrderIds(ctx), new Set<string>()),
        orFallback(clientEarnedByOrder(ctx), new Map<string, number>()),
      ])
    : [[], new Set<string>(), new Map<string, number>()];
  const scheduled = client ? await scheduledByOrder(db, client.id) : new Map<string, string>();
  const puntosPor100 = numberConfig(await readConfig(db), "puntos_por_100", 0.5);

  return (
    <div className="px-4 py-6 max-w-2xl mx-auto pb-8">

      <div className="mb-6 fade-up">
        <h2 className="font-headline text-2xl font-black text-gray-800">Mis Pedidos</h2>
        <p className="text-gray-500 text-sm mt-0.5">Historial de tus órdenes</p>
      </div>

      {pedidos.length > 0 ? (
        <div className="space-y-3">
          {pedidos.map((pedido, i) => {
            const cfg = ESTADO_CONFIG[pedido.status] ?? ESTADO_CONFIG["En Preparación"];
            const statusLabel = statusLabelFor(pedido, pedido.status);
            return (
              <div
                key={pedido.id}
                className={`neumorphic rounded-2xl p-4 flex flex-col gap-3 card-hover-lift fade-up-${Math.min(i + 1, 4)}`}
              >
                <div className="flex justify-between items-start gap-2">
                  <div>
                    <p className="font-bold text-sm text-gray-800">{formatOrderId(pedido.id)}</p>
                    <p className="text-2xs text-gray-500 mt-0.5">{formatDate(pedido.created_at)}</p>
                  </div>
                  <span className={`flex items-center gap-1 px-2.5 py-1 rounded-full text-2xs font-bold flex-shrink-0 ${cfg.classes}`}>
                    {cfg.icon}{statusLabel === "Finalizados" ? DELIVERED_LABEL : statusLabel}
                  </span>
                </div>

                <p className="text-xs text-gray-500 truncate">{pedido.items_desc}</p>

                {scheduled.has(pedido.id) && pedido.status !== "Cancelado" && (
                  <p className="inline-flex items-center gap-1.5 self-start text-2xs font-bold text-gray-700">
                    <CalendarClock size={12} className="text-brand-orange" aria-hidden /> Programado para {describeScheduled(scheduled.get(pedido.id) as string, new Date(pedido.created_at))}
                  </p>
                )}

                <OrderPoints
                  status={pedido.status}
                  earned={earned.get(pedido.id)}
                  upcoming={pedido.points_earned ?? pointsForTotal(Number(pedido.total), puntosPor100)}
                />

                <div className="flex items-center justify-between pt-3 border-t border-gray-200/50">
                  <span className="font-headline font-black text-brand-orange text-base">
                    ${Number(pedido.total).toLocaleString("es-AR")}
                  </span>
                  <div className="flex items-center gap-1">
                    {pedido.status === "Finalizados" && !reviewed.has(pedido.id) && (
                      <Link
                        href={`/cliente/resenas/${pedido.id}`}
                        aria-label={`Reseñar el pedido ${formatOrderId(pedido.id)}`}
                        className="flex items-center justify-center gap-0.5 min-h-[44px] min-w-[44px] px-2 text-xs font-black text-brand-orange hover:underline transition-colors"
                      >
                        Reseñar <ChevronRight size={13} />
                      </Link>
                    )}
                    <Link
                      href={`/cliente/pedidos/${pedido.id}`}
                      className="flex items-center justify-center gap-0.5 min-h-[44px] min-w-[44px] px-2 text-xs font-black text-gray-500 hover:text-brand-orange transition-colors"
                    >
                      {pedido.status === "Finalizados" || pedido.status === "Cancelado" ? "Ver detalle" : "Seguir pedido"} <ChevronRight size={13} />
                    </Link>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="neumorphic-inset rounded-2xl p-10 text-center fade-up">
          <div className="w-12 h-12 rounded-full neumorphic flex items-center justify-center mx-auto mb-4 text-gray-300">
            <ShoppingBag size={22} />
          </div>
          <p className="font-bold text-gray-500 text-sm">No tenés pedidos aún</p>
          <p className="text-gray-500 text-xs mt-1">¡Explorá el menú y hacé tu primer pedido!</p>
          <Link
            href="/cliente"
            className="gb-btn mt-5"
          >
            Ver Menú <ArrowRight size={14} />
          </Link>
        </div>
      )}
    </div>
  );
}
