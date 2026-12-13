"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Ban, Bike, CheckCircle2, Clock, CreditCard, MapPin, MapPinOff, Navigation, Phone, PackageCheck, WifiOff } from "lucide-react";
import type { ShiftStatus } from "@/lib/courier-shift-day";
import { openNativeSettings } from "@/lib/native-location";
import { useCourierTracking, type TrackingState } from "@/lib/useCourierTracking";
import { formatMoney, formatOrderId, minutesSince, parseItems } from "@/lib/orders";
import type { EnrichedOrder } from "@/lib/orders-server";
import { TOPIC_ALL_ORDERS, TOPIC_COURIER_SHIFTS } from "@/lib/live-refresh";
import { useLiveRefresh } from "@/lib/useLiveRefresh";
import { Modal } from "@/components/ui/Modal";
import {
  GEO_HINT_KEY,
  confirmDeliveryText,
  confirmDeliveryTitle,
  geoHintText,
  requestBrowserPoint,
  shouldShowGeoHint,
  type GeoFailure,
} from "@/lib/delivery-point";
import { InstallAppBanner } from "@/components/repartidor/InstallAppBanner";
import { showUnconfirmedNotice } from "@/lib/address-confidence";
import { UnconfirmedLocationNotice } from "@/components/admin/UnconfirmedLocationNotice";

interface Props {
  initialOrders: EnrichedOrder[];
  /** Quién es «yo» para los pedidos: el nombre solo se muestra y se manda al tomar. */
  userId: string;
  courierName: string;
  /** Habilitación del día. Sin "approved" no puede tomar pedidos. */
  shift: ShiftStatus;
  /** Modo libre: puede tomar pedidos sin asignar. En manual/automático los asigna el local. */
  selfAssign: boolean;
}

/** Mientras el local no lo habilita, el repartidor ve el estado y la pantalla se actualiza sola al responder. */
function ShiftCard({ shift }: { shift: Exclude<ShiftStatus, "approved"> }) {
  const pending = shift === "pending";
  return (
    <section
      role="status"
      aria-labelledby="shift-title"
      className={`neumorphic rounded-2xl p-5 space-y-2 ${pending ? "border-(color:--app-accent-text)!" : "border-(color:--app-bad)!"}`}
    >
      <h3 id="shift-title" className="flex items-center gap-2 font-black text-gray-800">
        {pending ? <Clock size={18} className="text-brand-orange" aria-hidden /> : <Ban size={18} className="text-red-500" aria-hidden />}
        {pending ? "Esperando que el local te habilite" : "El local no te habilitó hoy"}
      </h3>
      <p className="text-sm text-gray-600">
        {pending
          ? "Le llegó un aviso al local. Cuando te acepte vas a poder tomar pedidos; esta pantalla se actualiza sola."
          : "Si es un error, pedile al local que te habilite desde su panel."}
      </p>
    </section>
  );
}

const DEMO_POLL_MS = 5000;

const TRACKING_COPY: Record<Exclude<TrackingState, "off">, { text: string; className: string }> = {
  starting: { text: "Activando tu ubicación…", className: "badge-yellow" },
  on: { text: "Compartiendo tu ubicación con el local", className: "badge-green" },
  denied: { text: "Activá el permiso de ubicación para que el local vea por dónde vas", className: "badge-red" },
  unavailable: { text: "No pudimos leer tu ubicación. Revisá el GPS.", className: "badge-red" },
};

type ListIssue = "network" | "session" | "server";

const NETWORK_ERROR = "Sin conexión. Revisá tu internet y volvé a intentar.";

/** Dentro de la app, si el permiso de ubicación quedó denegado, se lleva a los ajustes para habilitarlo. */
function LocationDeniedCard() {
  return (
    <section aria-labelledby="loc-title" className="neumorphic rounded-2xl p-5 space-y-2 border-(color:--app-bad)!">
      <h3 id="loc-title" className="flex items-center gap-2 font-black text-gray-800">
        <MapPinOff size={18} className="text-red-500" aria-hidden /> La ubicación está bloqueada
      </h3>
      <p className="text-sm text-gray-600">
        El local no puede ver por dónde vas. En los ajustes de la app, entrá a Permisos → Ubicación y elegí
        &ldquo;Permitir todo el tiempo&rdquo;.
      </p>
      <button
        type="button"
        onClick={() => openNativeSettings()}
        className="w-full py-2.5 rounded-full neumorphic-inset text-brand-orange font-black text-sm"
      >
        Abrir ajustes de la app
      </button>
    </section>
  );
}

function TrackingBadge({ state }: { state: Exclude<TrackingState, "off"> }) {
  const { text, className } = TRACKING_COPY[state];
  return (
    <p role="status" className={`mt-3 inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold ${className}`}>
      <Navigation size={12} aria-hidden /> {text}
    </p>
  );
}

export default function CourierClient({ initialOrders, userId, courierName, shift, selfAssign }: Props) {
  const router = useRouter();
  const approved = shift === "approved";
  const [orders, setOrders] = useState<EnrichedOrder[]>(initialOrders);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** La última actualización falló: la lista en pantalla puede estar vieja. Distingue red, sesión vencida y error del servidor. */
  const [listIssue, setListIssue] = useState<ListIssue | null>(null);
  /** Pedido que se está por marcar como entregado (diálogo de confirmación). */
  const [confirmOrder, setConfirmOrder] = useState<EnrichedOrder | null>(null);
  /** Aviso de una sola vez cuando se entregó sin ubicación. */
  const [geoHint, setGeoHint] = useState<GeoFailure | null>(null);
  /** Reloj en minutos para que "hace X min" avance sin recargar. */
  const [, setTick] = useState(0);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/orders", { cache: "no-store" });
      if (res.status === 401) {
        setListIssue("session");
        return;
      }
      if (!res.ok) {
        setListIssue("server");
        return;
      }
      setOrders((await res.json()) as EnrichedOrder[]);
      setListIssue(null);
    } catch {
      // fetch rechaza por falta de red, abort o bloqueo de CORS: se conserva la lista y se reintenta en el próximo ciclo.
      setListIssue("network");
    }
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setTick((t) => t + 1), 60_000);
    // Al volver la conexión se actualiza sin esperar el próximo aviso.
    const onOnline = () => void refresh();
    window.addEventListener("online", onOnline);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", onOnline);
    };
  }, [refresh]);

  useLiveRefresh({ topic: TOPIC_ALL_ORDERS, refresh, demoPollMs: DEMO_POLL_MS });
  // Cuando el local responde, la página del servidor vuelve a leer la habilitación.
  const refreshShift = useCallback(() => router.refresh(), [router]);
  useLiveRefresh({ topic: TOPIC_COURIER_SHIFTS, refresh: refreshShift, demoPollMs: DEMO_POLL_MS, enabled: !approved });

  const mine = orders.filter((o) => o.courier_user_id === userId);
  const { state: tracking, native, deliveredPoint: lastPoint } = useCourierTracking(mine.length > 0);

  const showGeoHintOnce = (failure: GeoFailure) => {
    let seen = false;
    try {
      seen = window.localStorage.getItem(GEO_HINT_KEY) === "1";
      window.localStorage.setItem(GEO_HINT_KEY, "1");
    } catch {
      /* sin almacenamiento: el aviso puede repetirse */
    }
    if (shouldShowGeoHint(failure, seen)) setGeoHint(failure);
  };

  const act = async (
    id: string,
    body: { status: "Finalizados" } | { courier_name: string } | { picked_up: true },
  ) => {
    setBusyId(id);
    setError(null);
    try {
      // Al entregar se guarda la última posición de la app: es el punto de entrega en el mapa del admin.
      // Si la app nativa no tiene posición reciente, se pide la del navegador; sin permiso o GPS igual se entrega.
      let deliveredPoint = "status" in body ? lastPoint() : null;
      if ("status" in body && !deliveredPoint) {
        const geo = await requestBrowserPoint(typeof navigator === "undefined" ? undefined : navigator.geolocation);
        deliveredPoint = geo.point;
        if (geo.failure) showGeoHintOnce(geo.failure);
      }
      const res = await fetch("/api/orders", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, ...body, ...(deliveredPoint ? { delivered_point: deliveredPoint } : {}) }),
      });
      if (res.status === 401) {
        setListIssue("session");
        throw new Error("Tu sesión venció, volvé a entrar.");
      }
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(json.error ?? "No se pudo actualizar la entrega.");
      }
      await refresh();
    } catch (e: unknown) {
      // fetch rechaza con TypeError ("Failed to fetch") cuando no hay red.
      setError(e instanceof TypeError ? NETWORK_ERROR : e instanceof Error ? e.message : "No se pudo actualizar la entrega.");
    } finally {
      setBusyId(null);
    }
  };

  const available = selfAssign ? orders.filter((o) => o.courier_user_id === null && o.courier_name === null) : [];
  const others = selfAssign ? orders.filter((o) => (o.courier_user_id !== null || o.courier_name !== null) && o.courier_user_id !== userId) : [];

  const renderCard = (order: EnrichedOrder) => {
    const isMine = order.courier_user_id === userId;
    const isFree = order.courier_user_id === null && order.courier_name === null;
    const busy = busyId === order.id;
    const cash = order.payment_method === "Efectivo";

    return (
      <article key={order.id} className="neumorphic rounded-2xl p-4 space-y-3">
        <div className="flex justify-between items-start gap-3">
          <div className="min-w-0">
            <h3 className="font-headline font-black text-base text-gray-800">
              {formatOrderId(order.id)} <span className="font-medium text-gray-500">· {order.client_name}</span>
            </h3>
            <p className="text-[11px] text-gray-500 mt-0.5">En camino hace {minutesSince(order.ready_at ?? order.updated_at)} min</p>
          </div>
          <span className="font-headline font-black text-brand-orange shrink-0">{formatMoney(order.total)}</span>
        </div>

        <ul className="text-sm text-gray-600 space-y-0.5">
          {parseItems(order.items_desc).map((l) => (
            <li key={`${l.qty}-${l.name}`}>{l.qty}x {l.name}</li>
          ))}
        </ul>

        {order.delivery_address && (
          <a
            href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(order.delivery_address)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-start gap-2 min-h-11 py-2 text-sm font-bold text-brand-orange underline"
          >
            <MapPin size={16} className="shrink-0 mt-0.5" aria-hidden />
            {order.delivery_address}
          </a>
        )}
        {showUnconfirmedNotice(order) && <UnconfirmedLocationNotice mapLabel={order.address_map_label} />}
        {order.client_phone && (
          <a href={`tel:${order.client_phone.replace(/\s/g, "")}`} className="flex items-center gap-2 min-h-11 py-2 text-sm text-gray-600 hover:text-brand-orange">
            <Phone size={14} aria-hidden /> {order.client_phone}
          </a>
        )}
        {order.payment_method && (
          <p className={`flex items-center gap-2 text-sm font-bold ${cash ? "text-red-600" : "text-gray-500"}`}>
            <CreditCard size={14} aria-hidden />
            {cash ? `Cobrar ${formatMoney(order.total)} en efectivo` : `Pagado con ${order.payment_method}`}
          </p>
        )}
        {order.notes && <p className="text-xs text-gray-500 italic">&ldquo;{order.notes}&rdquo;</p>}

        {isFree && approved && selfAssign && (
          <button
            type="button"
            disabled={busy}
            onClick={() => act(order.id, { courier_name: courierName })}
            className="w-full flex items-center justify-center gap-2 py-3 rounded-full neumorphic-inset text-brand-orange font-black text-sm disabled:opacity-50"
          >
            <Bike size={16} aria-hidden /> Tomar pedido
          </button>
        )}
        {isMine && !order.picked_up_at && (
          <button
            type="button"
            disabled={busy}
            onClick={() => act(order.id, { picked_up: true })}
            className="w-full flex items-center justify-center gap-2 py-3 rounded-full neumorphic-inset text-brand-orange font-black text-sm disabled:opacity-50"
          >
            <Bike size={16} aria-hidden /> Salí con el pedido
          </button>
        )}
        {isMine && order.picked_up_at && (
          <p className="text-xs font-bold text-gray-500">Saliste hace {minutesSince(order.picked_up_at)} min</p>
        )}
        {isMine && (
          <button
            type="button"
            disabled={busy}
            onClick={() => setConfirmOrder(order)}
            className="w-full flex items-center justify-center gap-2 py-3 rounded-full btn-glow text-white font-black text-sm disabled:opacity-50"
          >
            <CheckCircle2 size={16} aria-hidden /> Marcar como entregado
          </button>
        )}
        {!isFree && !isMine && (
          <p className="text-xs font-bold text-gray-500">Asignado a {order.courier_name}</p>
        )}
      </article>
    );
  };

  return (
    <div className="space-y-5">
      <div>
        <h2 className="font-headline text-2xl font-black text-gray-800">Mis entregas</h2>
        <p className="text-gray-500 text-sm mt-1">Pedidos que ya salieron de cocina</p>
        {tracking !== "off" && <TrackingBadge state={tracking} />}
      </div>

      {listIssue === "network" && (
        <p role="status" className="flex items-center gap-2 text-xs font-bold text-gray-600 px-3 py-2 rounded-lg neumorphic-inset">
          <WifiOff size={14} className="shrink-0" aria-hidden /> Sin conexión: la lista puede estar desactualizada. Se actualiza sola al volver.
        </p>
      )}
      {listIssue === "server" && (
        <p role="alert" className="text-xs font-bold text-red-600 px-3 py-2 rounded-lg bg-red-50 border border-red-100">
          No se pudo actualizar la lista. Se reintenta sola.
        </p>
      )}
      {listIssue === "session" && (
        <p role="alert" className="flex flex-wrap items-center gap-x-2 text-xs font-bold text-red-600 px-3 py-2 rounded-lg bg-red-50 border border-red-100">
          Tu sesión venció, volvé a entrar.
          <a href="/login" className="inline-flex items-center min-h-11 underline">Ir a ingresar</a>
        </p>
      )}
      <InstallAppBanner />
      {!approved && <ShiftCard shift={shift} />}
      {native === true && tracking === "denied" && <LocationDeniedCard />}

      {geoHint && (
        <p role="status" className="flex items-start gap-2 text-xs font-bold text-gray-600 px-3 py-2 rounded-lg neumorphic-inset">
          <MapPinOff size={14} className="shrink-0 mt-0.5" aria-hidden />
          <span className="flex-1">{geoHintText(geoHint)}</span>
          <button type="button" onClick={() => setGeoHint(null)} className="min-h-11 px-2 underline shrink-0">Entendido</button>
        </p>
      )}

      <Modal
        open={confirmOrder !== null}
        onClose={() => setConfirmOrder(null)}
        size="sm"
        title={confirmOrder ? confirmDeliveryTitle(formatOrderId(confirmOrder.id)) : ""}
        description={confirmOrder ? confirmDeliveryText(confirmOrder.delivery_address) : undefined}
        footer={
          <>
            <button
              type="button"
              onClick={() => setConfirmOrder(null)}
              className="min-h-11 px-5 rounded-full neumorphic-inset text-gray-600 font-bold text-sm"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={() => {
                const id = confirmOrder?.id;
                setConfirmOrder(null);
                if (id) void act(id, { status: "Finalizados" });
              }}
              className="min-h-11 px-5 rounded-full btn-glow text-white font-black text-sm"
            >
              Sí, entregado
            </button>
          </>
        }
      >
        <p className="sr-only">Confirmá que el pedido ya llegó al cliente.</p>
      </Modal>

      {error && (
        <p role="alert" className="text-xs font-bold text-red-600 px-3 py-2 rounded-lg bg-red-50 border border-red-100">{error}</p>
      )}

      <section aria-labelledby="mine-title" className="space-y-3">
        <h3 id="mine-title" className="text-[11px] font-bold text-gray-500 uppercase tracking-widest">
          Asignados a mí ({mine.length})
        </h3>
        {mine.length === 0 ? (
          <div className="neumorphic-inset rounded-2xl p-6 text-center text-sm text-gray-500">
            {selfAssign ? "No tenés entregas asignadas. Tomá un pedido de la lista." : "No tenés entregas asignadas. Cuando el local te asigne una, aparece acá."}
          </div>
        ) : (
          mine.map(renderCard)
        )}
      </section>

      {selfAssign && (
      <section aria-labelledby="free-title" className="space-y-3">
        <h3 id="free-title" className="text-[11px] font-bold text-gray-500 uppercase tracking-widest">
          Disponibles ({available.length})
        </h3>
        {available.length === 0 ? (
          <div className="neumorphic-inset rounded-2xl p-6 text-center text-sm text-gray-500 flex flex-col items-center gap-2">
            <PackageCheck size={22} className="text-gray-300" aria-hidden />
            No hay pedidos esperando repartidor.
          </div>
        ) : (
          available.map(renderCard)
        )}
      </section>
      )}

      {others.length > 0 && (
        <section aria-labelledby="others-title" className="space-y-3">
          <h3 id="others-title" className="text-[11px] font-bold text-gray-500 uppercase tracking-widest">
            Con otros repartidores ({others.length})
          </h3>
          {others.map(renderCard)}
        </section>
      )}
    </div>
  );
}
