"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isSameDayAR } from "@/lib/time-ar";
import { sendToDispatcher } from "@/utils/api";
import { CalendarClock, Wallet, UtensilsCrossed, Timer } from "lucide-react";
import { DEFAULT_SCHEDULE_SETTINGS } from "@/lib/scheduling";
import { Modal } from "@/components/ui/Modal";
import { Field } from "@/components/ui/Field";
import { Button } from "@/components/ui/Button";
import { formatMoney, formatOrderId, isActiveStatus } from "@/lib/orders";
import { finishedStats } from "@/lib/reports/completion";
import { TOPIC_ALL_ORDERS, TOPIC_COURIER_SHIFTS } from "@/lib/live-refresh";
import { useLiveRefresh } from "@/lib/useLiveRefresh";
import type { EnrichedOrder } from "@/lib/orders-server";
import type { OrderStatus } from "@/types/database";
import { cn } from "@/lib/cn";
import { COLUMNS, KanbanColumn, countLate } from "./KanbanColumn";

interface Props {
  initialOrders: EnrichedOrder[];
  /** Demora objetivo configurada (`tiempo_entrega_min`), contra la que se mide el porcentaje. */
  targetMinutes: number;
  /** Minutos antes de la hora de un pedido programado en que pasa a «preparar» (`programados_aviso_min`). */
  prepLeadMinutes?: number;
}

const DEMO_POLL_MS = 5000;
/** En demo todos los repartidores están habilitados: la lista no cambia y no hace falta consultarla seguido. */
const COURIERS_DEMO_POLL_MS = 60_000;
const MAX_FINISHED_SHOWN = 10;
/** Margen inferior (padding del contenedor) que deja el tablero al ocupar el alto. */
const BOARD_BOTTOM_GAP = 16;
const BOARD_MIN_HEIGHT = 416;

/** "Hoy" en hora argentina, aunque el navegador esté en otra zona. */
function isToday(iso: string): boolean {
  return isSameDayAR(iso, new Date());
}

export default function TableroClient({ initialOrders, targetMinutes, prepLeadMinutes = DEFAULT_SCHEDULE_SETTINGS.prepLeadMin }: Props) {
  const [orders, setOrders] = useState<EnrichedOrder[]>(initialOrders);
  const [onlyScheduled, setOnlyScheduled] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [isNewOrderModalOpen, setIsNewOrderModalOpen] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [newOrderError, setNewOrderError] = useState<string | null>(null);
  const [couriers, setCouriers] = useState<string[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const boardRef = useRef<HTMLDivElement>(null);
  const [boardHeight, setBoardHeight] = useState<number | null>(null);

  // En escritorio el tablero ocupa todo el alto que queda visible debajo de él.
  useEffect(() => {
    const measure = () => {
      const el = boardRef.current;
      if (!el || window.innerWidth < 1024) return setBoardHeight(null);
      const scroller = el.closest<HTMLElement>(".overflow-y-auto");
      const offset = el.getBoundingClientRect().top + (scroller?.scrollTop ?? 0) - (scroller?.getBoundingClientRect().top ?? 0);
      const available = (scroller?.clientHeight ?? window.innerHeight) - offset - BOARD_BOTTOM_GAP;
      setBoardHeight(Math.max(BOARD_MIN_HEIGHT, Math.floor(available)));
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  const [mobileStatus, setMobileStatus] = useState<OrderStatus>("Recibidos");
  const busyRef = useRef<string | null>(null);

  const refresh = useCallback(async () => {
    // No pisar el estado optimista mientras hay un cambio en vuelo.
    if (busyRef.current) return;
    try {
      const res = await fetch("/api/orders", { cache: "no-store" });
      if (res.ok && !busyRef.current) setOrders((await res.json()) as EnrichedOrder[]);
    } catch {
      /* sin red: se reintenta en el próximo ciclo */
    }
  }, []);

  // Reloj compartido: un solo intervalo mueve los contadores de todos los pedidos.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Solo los repartidores habilitados hoy: la lista cambia cuando el admin habilita o deshabilita a alguno.
  const refreshCouriers = useCallback(
    () =>
      fetch("/api/couriers", { cache: "no-store" })
        .then((res) => (res.ok ? (res.json() as Promise<string[]>) : null))
        .then((names) => { if (names) setCouriers(names); })
        .catch(() => { /* sin lista, el selector no se muestra */ }),
    [],
  );
  useEffect(() => {
    void refreshCouriers();
  }, [refreshCouriers]);
  useLiveRefresh({ topic: TOPIC_COURIER_SHIFTS, refresh: refreshCouriers, demoPollMs: COURIERS_DEMO_POLL_MS });

  // Los pedidos del cliente llegan solos: un aviso en tiempo real dispara la consulta
  // (en modo demo, sin tiempo real, se consulta cada pocos segundos).
  useLiveRefresh({ topic: TOPIC_ALL_ORDERS, refresh, demoPollMs: DEMO_POLL_MS });

  const stats = useMemo(() => {
    const todays = orders.filter((o) => isToday(o.created_at));
    const times = finishedStats(todays.filter((o) => o.status === "Finalizados"), targetMinutes);
    return {
      ventasHoy: todays.reduce((sum, o) => sum + o.total, 0),
      activos: orders.filter((o) => isActiveStatus(o.status)).length,
      avgMinutes: times.avgMinutes === null ? null : Math.round(times.avgMinutes),
      onTargetPct: times.onTargetPct === null ? null : Math.round(times.onTargetPct),
    };
  }, [orders, targetMinutes]);

  const assignCourier = async (id: string, courierName: string | null) => {
    const previous = orders;
    busyRef.current = id;
    setBusyId(id);
    setMoveError(null);
    setOrders((prev) => prev.map((o) => (o.id === id ? { ...o, courier_name: courierName } : o)));

    try {
      const res = await fetch("/api/orders", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, courier_name: courierName }),
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(json.error ?? "No se pudo asignar el repartidor.");
      }
    } catch (e: unknown) {
      setOrders(previous);
      setMoveError(e instanceof Error ? e.message : "No se pudo asignar el repartidor.");
    } finally {
      busyRef.current = null;
      setBusyId(null);
      void refresh();
    }
  };

  const moveOrder = async (id: string, newStatus: OrderStatus) => {
    if (newStatus === "Cancelado" && !confirm(`¿Cancelar el pedido ${formatOrderId(id)}?`)) return;

    const previous = orders;
    busyRef.current = id;
    setBusyId(id);
    setMoveError(null);
    setOrders((prev) =>
      newStatus === "Cancelado"
        ? prev.filter((o) => o.id !== id)
        : prev.map((o) => (o.id === id ? { ...o, status: newStatus } : o)),
    );

    try {
      const res = await fetch("/api/orders", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, status: newStatus }),
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(json.error ?? "No se pudo actualizar el pedido.");
      }
      // Los pedidos nacidos en Fudo se despachan desde Fudo: no se avisa al despachador.
      if (previous.find((o) => o.id === id)?.channel !== "fudo") sendToDispatcher("status_update", {
        orderId: id,
        newStatus,
        timestamp: new Date().toISOString(),
      }).catch(() => null);
    } catch (e: unknown) {
      setOrders(previous);
      setMoveError(e instanceof Error ? e.message : "No se pudo actualizar el pedido.");
    } finally {
      busyRef.current = null;
      setBusyId(null);
      void refresh();
    }
  };

  const handleNewOrderSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setIsSubmitting(true);
    setNewOrderError(null);
    const formData = new FormData(e.currentTarget);

    try {
      const res = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items_desc: formData.get("items") as string,
          total: Number(formData.get("price")),
        }),
      });

      if (!res.ok) throw new Error("Error al crear pedido");
      const created = (await res.json()) as { id: string; items_desc: string; total: number };
      setIsNewOrderModalOpen(false);
      await refresh();

      sendToDispatcher("new_order", {
        orderId: created.id,
        items: created.items_desc,
        price: formatMoney(created.total),
        customerName: formData.get("customer"),
        timestamp: new Date().toISOString(),
      }).catch(() => null);
    } catch {
      setNewOrderError("No se pudo crear el pedido. Intentá de nuevo.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const ordersFor = (status: OrderStatus) => {
    const list = orders.filter((o) => o.status === status && (!onlyScheduled || o.scheduled_for));
    return status === "Finalizados"
      ? [...list].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, MAX_FINISHED_SHOWN)
      : list;
  };

  // Programados que siguen en el proceso (no cuenta Finalizados ni Cancelados).
  const scheduledCount = orders.filter((o) => o.scheduled_for && o.status !== "Finalizados" && o.status !== "Cancelado").length;

  return (
    <section className="p-1 md:p-3 gap-3 md:gap-4 flex flex-col">
      {/* KPIs */}
      <div className="grid grid-cols-3 gap-2 md:gap-3 shrink-0">
        <div className="card-3d px-2.5 py-2 md:px-4 md:py-3 neumorphic rounded-2xl flex items-center justify-between gap-2 min-w-0 group fade-up-1">
          <div>
            <p className="text-gray-500 text-[11px] font-bold uppercase tracking-wider md:tracking-widest mb-1 truncate">Ventas Hoy</p>
            <h3 className="text-sm sm:text-base md:text-xl font-headline font-black text-gray-800 truncate">{formatMoney(stats.ventasHoy)}</h3>
          </div>
          <div className="hidden sm:flex w-10 h-10 rounded-full neumorphic-inset items-center justify-center text-brand-orange shrink-0 group-hover:scale-110 transition-transform duration-300">
            <Wallet size={20} aria-hidden />
          </div>
        </div>
        <div className="card-3d px-2.5 py-2 md:px-4 md:py-3 neumorphic rounded-2xl flex items-center justify-between gap-2 min-w-0 group fade-up-2">
          <div>
            <p className="text-gray-500 text-[11px] font-bold uppercase tracking-wider md:tracking-widest mb-1 truncate">Pedidos Activos</p>
            <h3 className="text-sm sm:text-base md:text-xl font-headline font-black text-gray-800 truncate">{stats.activos}</h3>
          </div>
          <div className="hidden sm:flex w-10 h-10 rounded-full neumorphic-inset items-center justify-center text-brand-green shrink-0 group-hover:scale-110 transition-transform duration-300">
            <UtensilsCrossed size={20} aria-hidden />
          </div>
        </div>
        <div className="card-3d px-2.5 py-2 md:px-4 md:py-3 neumorphic rounded-2xl flex items-center justify-between gap-2 min-w-0 group fade-up-3">
          <div>
            <p className="text-gray-500 text-[11px] font-bold uppercase tracking-wider md:tracking-widest mb-1 truncate">Tiempo · a tiempo</p>
            <h3
              title={`Promedio de hoy y % de pedidos cerrados en ${targetMinutes} min o menos`}
              className="text-sm sm:text-base md:text-xl font-headline font-black text-gray-800 truncate"
            >
              {stats.avgMinutes === null ? "—" : `${stats.avgMinutes} min`} · {stats.onTargetPct === null ? "—" : `${stats.onTargetPct}%`}
            </h3>
          </div>
          <div className="hidden sm:flex w-10 h-10 rounded-full neumorphic-inset items-center justify-center text-gray-600 shrink-0 group-hover:scale-110 transition-transform duration-300">
            <Timer size={20} aria-hidden />
          </div>
        </div>
      </div>

      {/* Kanban */}
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3 px-1 shrink-0">
          <h2 className="font-headline font-bold text-base md:text-lg text-gray-800 tracking-tight">Órdenes en tiempo real</h2>
          <div className="flex gap-3">
            {(scheduledCount > 0 || onlyScheduled) && (
              <button
                type="button"
                aria-pressed={onlyScheduled}
                onClick={() => setOnlyScheduled((v) => !v)}
                className={cn(
                  "inline-flex items-center gap-1.5 min-h-10 sm:min-h-0 rounded-xl px-3.5 py-1.5 text-xs font-black transition-colors",
                  onlyScheduled ? "bg-brand-orange text-white" : "neumorphic-inset text-gray-700",
                )}
              >
                <CalendarClock size={14} aria-hidden />
                Programados ({scheduledCount})
              </button>
            )}
            <Button size="sm" className="min-h-10 sm:min-h-0" onClick={() => setIsNewOrderModalOpen(true)}>+ Nuevo Pedido</Button>
          </div>
        </div>

        {moveError && (
          <p role="alert" className="text-xs font-bold text-red-600 px-3 py-2 rounded-lg bg-red-50 border border-red-100 shrink-0">
            {moveError}
          </p>
        )}

        {/* Celular y tablet: una etapa por vez, elegida con estas pestañas. */}
        <div role="tablist" aria-label="Etapas del pedido" className="lg:hidden grid grid-cols-4 gap-1.5 shrink-0">
          {COLUMNS.map((column) => {
            const selected = column.status === mobileStatus;
            const count = ordersFor(column.status).length;
            const late = countLate(column.status, ordersFor(column.status), now, prepLeadMinutes);
            return (
              <button
                key={column.status}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setMobileStatus(column.status)}
                className={cn(
                  "relative flex flex-col items-center gap-0.5 rounded-xl border-t-4 px-1 py-2 text-[10px] sm:text-xs font-black uppercase tracking-wide transition-colors",
                  column.accentTop,
                  selected
                    ? "bg-[var(--app-surface)] text-gray-800 shadow-[var(--app-card-shadow)]"
                    : "neumorphic-inset text-gray-500",
                )}
              >
                <span className="truncate max-w-full">{column.title}</span>
                <span className="text-base sm:text-lg leading-none">{count}</span>
                {late > 0 && (
                  <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-red-500" aria-label={`${late} demorados`} />
                )}
              </button>
            );
          })}
        </div>

        <div
          ref={boardRef}
          style={boardHeight ? { height: boardHeight } : undefined}
          className="grid grid-cols-1 lg:grid-cols-4 gap-3 lg:min-h-[26rem]"
        >
          {COLUMNS.map((column) => (
            <KanbanColumn
              key={column.status}
              config={column}
              orders={ordersFor(column.status)}
              busyId={busyId}
              now={now}
              prepLeadMin={prepLeadMinutes}
              onMove={moveOrder}
              couriers={couriers}
              onAssign={assignCourier}
              className={cn(
                "max-h-[calc(100dvh-20rem)] min-h-[16rem] lg:max-h-none lg:min-h-0",
                column.status === mobileStatus ? "flex" : "hidden lg:flex",
              )}
            />
          ))}
        </div>
      </div>

      {/* Modal: Nuevo Pedido (mostrador) */}
      <Modal
        open={isNewOrderModalOpen}
        onClose={() => { setIsNewOrderModalOpen(false); setNewOrderError(null); }}
        title="Nuevo Pedido"
        footer={
          <Button type="submit" form="new-order-form" fullWidth disabled={isSubmitting}>
            {isSubmitting ? "Creando..." : "Crear Pedido"}
          </Button>
        }
      >
        <form id="new-order-form" onSubmit={handleNewOrderSubmit} className="space-y-5">
          <Field label="Nombre del Cliente" name="customer" type="text" placeholder="Ej. Juan Pérez" />
          <Field label="Ítems (Descripción)" name="items" type="text" required placeholder="Ej. 2x Hamburguesa Clásica" />
          <Field label="Precio Total ($)" name="price" type="number" step="100" required placeholder="Ej. 3500" />
          {newOrderError && (
            <p role="alert" className="text-xs font-bold text-red-600 px-3 py-2 rounded-lg bg-red-50 border border-red-100">
              {newOrderError}
            </p>
          )}
        </form>
      </Modal>
    </section>
  );
}
