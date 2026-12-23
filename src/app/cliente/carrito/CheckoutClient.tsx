"use client";

import { useMemo, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Banknote, CalendarClock, Clock, CreditCard, Gift, ImageIcon, Loader2, MapPin, Minus, Plus, Search, ShoppingBag, Trash2, X } from "lucide-react";
import { formatMoney, REWARDS } from "@/lib/orders";
import type { CheckoutMethod } from "@/lib/payments/methods";
import { applyReward } from "@/lib/rewards";
import { describeScheduled, type ScheduleDay } from "@/lib/scheduling";
import { buttonClasses } from "@/lib/buttonClasses";
import { cn } from "@/lib/cn";
import { pickSuggestions, type Suggestion } from "@/lib/catalog/category-order";
import { AddToCartButton } from "../_components/AddToCartButton";
import { apiOptions, describeCartOptions } from "@/lib/cart-line";
import { deliveryDetails, EMPTY_ADDRESS_FORM, geocodeQuery, isAddressSearchable, normalizeAddressForm, type AddressForm } from "@/lib/client-address";
import { ADDRESS_LABEL_MAX, type SavedAddressView } from "@/lib/client-addresses-schema";
import { AddressSearchForm, type Place } from "@/components/cliente/AddressSearchForm";
import { AddressConfirmSummary } from "@/components/cliente/AddressConfirmSummary";
import { useDeliveryQuote } from "@/components/cliente/useDeliveryQuote";
import { useCart } from "../_components/CartProvider";
import { useCartReview } from "./useCartReview";

interface Props {
  /** «Mis direcciones» del cliente (la principal primero), con sus coordenadas. */
  addresses: SavedAddressView[];
  /** Tope de direcciones guardadas. */
  maxAddresses: number;
  /** Forma de pago preferida del cliente: llega preseleccionada si el local la ofrece ahora. */
  preferredPayment: CheckoutMethod | null;
  /** Localidad que se completa de antemano en el formulario (configurable). */
  defaultLocality: string;
  paused: boolean;
  /** Direcciones de ejemplo para probar sin buscar (solo modo demo). */
  showSamples: boolean;
  /** Saldo de puntos del cliente. */
  points: number;
  /** Saldo a favor disponible en pesos: paga parte del pedido (envío incluido) o todo. */
  credit: number;
  /** Nombre de la categoría de cada producto (id → nombre), para valuar el canje. */
  productCategories: Record<string, string>;
  /** Bebidas y postres visibles en el portal para sugerir antes de pagar. */
  suggestions: Suggestion[];
  /** Formas de pago que el local ofrece ahora (ya filtradas por interruptor y credenciales). Vacío = no se puede pedir. */
  methods: CheckoutMethod[];
  /** Días y horarios válidos para programar el pedido (vacío = no se ofrece). */
  scheduleDays: ScheduleDay[];
  /** Aviso cuando el local está cerrado por horario (ahora solo se puede programar); null si está abierto. */
  closedMessage: string | null;
  /** Anticipación mínima (minutos) para pagar con Mercado Pago un pedido programado. */
  mercadoPagoLeadMin: number;
}

export default function CheckoutClient({ addresses, maxAddresses, preferredPayment, defaultLocality, paused, showSamples, points, credit, productCategories, suggestions, methods, scheduleDays, closedMessage, mercadoPagoLeadMin }: Props) {
  const router = useRouter();
  const { lines, subtotal, setQty, clear, rewardId, setReward, ready, updatePrices } = useCart();
  const review = useCartReview(lines, ready, updatePrices);
  const problemLines = lines.filter((l) => review.issues[l.key]);
  const picks = useMemo(() => pickSuggestions(suggestions, lines), [suggestions, lines]);

  // null = «otra dirección» (formulario). Con direcciones guardadas arranca en la principal.
  const [pickedAddressId, setPickedAddressId] = useState<string | null>((addresses.find((a) => a.isDefault) ?? addresses[0])?.id ?? null);
  const savedPicked = addresses.find((a) => a.id === pickedAddressId) ?? null;
  const [form, setForm] = useState<AddressForm>({ ...EMPTY_ADDRESS_FORM, locality: defaultLocality });
  const [newPlace, setNewPlace] = useState<Place | null>(null);
  // La dirección nueva se confirma con una casilla; cambiar calle, altura, localidad o el punto la desmarca.
  const [addressConfirmed, setAddressConfirmed] = useState(false);
  const [saveAsMine, setSaveAsMine] = useState(true);
  const [addressLabel, setAddressLabel] = useState("");
  const limitReached = addresses.length >= maxAddresses;
  const changePlace = (next: Place | null) => {
    setNewPlace(next);
    setAddressConfirmed(false);
  };
  const changeForm = (next: AddressForm) => {
    if (geocodeQuery(next) !== geocodeQuery(form)) setAddressConfirmed(false);
    setForm(next);
  };
  const addressReady = savedPicked !== null || (newPlace !== null && addressConfirmed);
  const address: Place | null = savedPicked ? { label: savedPicked.text, lat: savedPicked.lat, lng: savedPicked.lng } : newPlace;
  const { quote, quoting } = useDeliveryQuote(address);
  const [picked, setPayment] = useState<CheckoutMethod | null>(preferredPayment);
  const payment = picked !== null && methods.includes(picked) ? picked : (methods[0] ?? null);
  const [notes, setNotes] = useState("");
  const [whenPick, setWhen] = useState<"asap" | "later">("asap");
  // El servidor puede avisar que cerró con la página abierta; si el servidor vuelve a mandar el estado, manda él.
  const [serverClosed, setServerClosed] = useState<string | null>(null);
  const [seenClosed, setSeenClosed] = useState(closedMessage);
  if (seenClosed !== closedMessage) {
    setSeenClosed(closedMessage);
    setServerClosed(null);
  }
  const closedText = closedMessage ?? serverClosed;
  const when = closedText ? "later" : whenPick;
  const [dayKey, setDayKey] = useState(scheduleDays[0]?.date ?? "");
  const [timeValue, setTimeValue] = useState("");
  const [renderedAt] = useState(() => Date.now());
  const [submitting, setSubmitting] = useState(false);
  const [placed, setPlaced] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [serverTotal, setServerTotal] = useState<{ base: number; value: number } | null>(null);
  const [searchRun, setSearchRun] = useState(0);

  // Programar: con Mercado Pago el horario necesita más anticipación (el link de pago tiene que seguir vigente).
  // El día elegido puede no estar en los horarios que vuelve a mandar el servidor (cerró mientras compraba): se toma el primero.
  const day = scheduleDays.find((d) => d.date === dayKey) ?? scheduleDays[0];
  const daySlots = (day?.slots ?? []).filter(
    (s) => payment !== "Mercado Pago" || Date.parse(s.iso) - renderedAt >= mercadoPagoLeadMin * 60_000,
  );
  // Cerrado: el primer horario disponible llega preseleccionado.
  const effectiveTime = timeValue || (closedText ? (daySlots[0]?.value ?? "") : "");
  const chosenSlot = when === "later" ? (daySlots.find((s) => s.value === effectiveTime) ?? null) : null;
  const scheduleMissing = when === "later" && chosenSlot === null;
  const noScheduleWhileClosed = closedText !== null && scheduleDays.length === 0;
  const scheduledText = chosenSlot ? describeScheduled(chosenSlot.iso) : null;

  const covered = quote?.covered === true ? quote : null;
  const fee = covered?.fee ?? 0;
  const minOrder = covered?.minOrder ?? 0;
  const belowMin = covered !== null && subtotal < minOrder;
  const outOfZone = quote?.covered === false;

  // Mismo cálculo que hace el servidor al confirmar; el servidor sigue siendo el que manda.
  const reward = REWARDS.find((r) => r.id === rewardId) ?? null;
  const rewardOutcome = !reward
    ? null
    : points < reward.puntosRequeridos
      ? ({ ok: false, message: "No te alcanzan los puntos para este canje." } as const)
      : applyReward(
          reward,
          lines.map((l) => ({ qty: l.qty, price: l.price, categoria: productCategories[l.id] ?? null })),
          subtotal,
        );
  const discount = rewardOutcome?.ok ? rewardOutcome.discount : 0;
  const rewardBlocked = rewardOutcome?.ok === false;
  const payable = subtotal - discount + fee;
  // Misma cuenta que el servidor: el saldo a favor cubre hasta el total, envío incluido.
  const creditApplied = Math.min(credit, Math.max(0, payable));
  const calculatedTotal = payable - creditApplied;
  // Si el servidor avisó que el precio cambió, se muestra su total mientras no cambie lo que armó el cliente.
  const total = serverTotal && serverTotal.base === calculatedTotal ? serverTotal.value : calculatedTotal;
  // Con el saldo cubriendo todo no hay nada que pagar: no se abre Mercado Pago.
  const payOnline = payment === "Mercado Pago" && total > 0;
  const canOrder = payment !== null && address !== null && addressReady && covered !== null && !belowMin && !quoting && !rewardBlocked && !scheduleMissing && !noScheduleWhileClosed && problemLines.length === 0;

  const confirm = async () => {
    if (!address) return;
    // Una dirección de ejemplo (demo) se elige sin completar el formulario: va solo el punto, sin partes.
    const sentForm = isAddressSearchable(form) ? form : null;
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/client/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: lines.map((l) => ({ productId: l.id, qty: l.qty, options: apiOptions(l.options) })),
          // Una guardada viaja solo por id: el servidor toma el texto y las coordenadas de la base.
          ...(savedPicked
            ? { addressId: savedPicked.id }
            : {
                address: { address: address.label, lat: address.lat, lng: address.lng },
                addressForm: sentForm ? normalizeAddressForm(sentForm) : undefined,
                proof: newPlace?.proof,
                verified: newPlace?.verified,
                mapLabel: newPlace?.label,
                saveAddress: saveAsMine && !limitReached && sentForm !== null,
                addressLabel: addressLabel.trim() || undefined,
              }),
          paymentMethod: payment,
          notes: notes.trim() || undefined,
          rewardId: reward?.id,
          expectedTotal: total,
          scheduledFor: chosenSlot?.value,
        }),
      });
      const json = (await res.json()) as { id?: string; paymentUrl?: string; intentId?: string; error?: string; code?: string; total?: number };
      if (!res.ok) {
        // Cerró con la página abierta: se pasa a programado sin tocar carrito, dirección ni notas.
        if (json.code === "closed_hours") {
          setServerClosed(json.error ?? "Ahora estamos cerrados. Dejá tu pedido programado.");
          setWhen("later");
          router.refresh();
        }
        // Los medios cambiaron desde que se abrió el carrito: se vuelven a pedir al servidor.
        if (json.code === "payment_not_supported") router.refresh();
        if (json.code === "address_unverified") changePlace(null);
        // El precio cambió: se muestra el total nuevo y hay que confirmar de nuevo, sin tocar el carrito.
        if (json.code === "total_changed" && typeof json.total === "number") {
          setServerTotal({ base: calculatedTotal, value: json.total });
          throw new Error(`El precio cambió: el total ahora es ${formatMoney(json.total)}. Revisalo y confirmá de nuevo.`);
        }
        throw new Error(json.error ?? "No se pudo crear el pedido. Revisá tu conexión y probá de nuevo; si el problema sigue, escribinos por WhatsApp.");
      }

      // Mercado Pago: el pedido se crea cuando se acredita el pago. Se limpia el carrito y se va a pagar.
      if (json.paymentUrl) {
        setPlaced(true);
        clear();
        window.location.assign(json.paymentUrl);
        return;
      }

      if (!json.id) throw new Error("No se pudo crear el pedido. Revisá tu conexión y probá de nuevo; si el problema sigue, escribinos por WhatsApp.");
      setPlaced(true);
      clear();
      router.push(`/cliente/pedidos/${json.id}`);
      router.refresh();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No se pudo crear el pedido. Revisá tu conexión y probá de nuevo; si el problema sigue, escribinos por WhatsApp.");
      setSubmitting(false);
    }
  };

  // Pedido enviado: se limpió el carrito y se está yendo al seguimiento.
  if (placed) {
    return (
      <div role="status" className="px-4 py-16 max-w-2xl mx-auto flex flex-col items-center gap-3 text-gray-500">
        <Loader2 size={28} className="animate-spin text-brand-orange" aria-hidden />
        <p className="font-bold text-sm">¡Pedido enviado! Abriendo el seguimiento...</p>
        {scheduledText && <p className="text-xs">Programado para {scheduledText}</p>}
      </div>
    );
  }

  // Todavía no se leyó el carrito guardado: sin esto parpadea «Tu carrito está vacío».
  if (!ready) return <div className="px-4 py-6 max-w-2xl mx-auto"><div className="h-40 rounded-2xl shimmer" aria-hidden /></div>;

  if (lines.length === 0) {
    return (
      <div className="px-4 py-6 max-w-2xl mx-auto">
        <div className="neumorphic-inset rounded-2xl p-10 text-center">
          <div className="w-12 h-12 rounded-full neumorphic flex items-center justify-center mx-auto mb-4 text-gray-300">
            <ShoppingBag size={22} aria-hidden />
          </div>
          <p className="font-bold text-gray-500 text-sm">Tu carrito está vacío</p>
          {reward && (
            <p className="mt-2 text-xs text-gray-500">
              Elegiste &ldquo;{reward.nombre}&rdquo;: agregá productos del menú para usarlo.
            </p>
          )}
          <Link href="/cliente" className={cn("mt-5 inline-flex", buttonClasses("primary", "md"))}>
            Ver menú
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="px-4 py-6 max-w-2xl mx-auto pb-8 space-y-6">
      <div className="flex items-center gap-4">
        <Link href="/cliente" aria-label="Volver al menú" className={buttonClasses("icon", "sm")}>
          <ArrowLeft className="w-4 h-4" />
        </Link>
        <div>
          <h2 className="font-headline text-2xl font-black text-gray-800">Tu pedido</h2>
          <p className="text-gray-500 text-xs mt-0.5">Revisá y confirmá</p>
        </div>
      </div>

      {paused && (
        <p role="alert" className="px-4 py-3 rounded-2xl bg-yellow-50 border border-yellow-200 text-yellow-800 text-xs font-bold">
          El local pausó los pedidos por un rato. Podés dejar el carrito armado e intentar más tarde.
        </p>
      )}

      {closedText && (
        <p role="status" className="flex items-start gap-2 px-4 py-3 rounded-2xl bg-yellow-50 border border-yellow-200 text-yellow-800 text-xs font-bold">
          <Clock size={16} className="shrink-0 mt-px" aria-hidden />
          <span>
            {closedText}
            {noScheduleWhileClosed && " Por ahora no hay horarios disponibles para programar: probá más tarde."}
          </span>
        </p>
      )}

      {review.repriced.length > 0 && (
        <p role="status" className="px-4 py-3 rounded-2xl bg-yellow-50 border border-yellow-200 text-yellow-800 text-xs font-bold">
          Actualizamos el precio de {review.repriced.join(", ")} al de hoy. Revisá el total antes de confirmar.
        </p>
      )}

      {reward && rewardOutcome && (
        <section
          aria-label="Canje de puntos"
          className={cn(
            "rounded-2xl p-4 flex items-start gap-3 border animate-pop-in",
            rewardOutcome.ok ? "badge-green border-transparent" : "bg-yellow-50 border-yellow-200 text-yellow-800",
          )}
        >
          <Gift size={18} className="shrink-0 mt-0.5" aria-hidden />
          <div className="flex-1 min-w-0 text-xs">
            <p className="font-black text-sm">{reward.nombre}</p>
            <p className="mt-0.5 font-medium">
              {rewardOutcome.ok
                ? `Descuenta ${formatMoney(rewardOutcome.discount)}. Se usan ${reward.puntosRequeridos} de tus ${points} puntos al confirmar el pedido.`
                : rewardOutcome.message}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setReward(null)}
            aria-label={`Quitar el canje ${reward.nombre}`}
            className="w-10 h-10 sm:w-8 sm:h-8 rounded-full neumorphic flex items-center justify-center text-gray-600 shrink-0"
          >
            <X size={14} aria-hidden />
          </button>
        </section>
      )}

      <ul className="space-y-3 stagger">
        {lines.map((line) => (
          <li key={line.key} className="neumorphic rounded-2xl p-3 flex items-center gap-3">
            <div className="w-16 h-16 rounded-xl neumorphic-inset overflow-hidden relative shrink-0 flex items-center justify-center">
              {line.image_url ? (
                <Image src={line.image_url} alt="" fill sizes="64px" className="object-cover" />
              ) : (
                <ImageIcon size={20} className="text-gray-300" aria-hidden />
              )}
            </div>
            <div className="flex-1 min-w-0">
              <p className="font-bold text-sm text-gray-800 truncate">{line.name}</p>
              {line.options && line.options.length > 0 && (
                <p className="text-xs text-gray-500 mt-0.5 line-clamp-3">{describeCartOptions(line.options)}</p>
              )}
              <p className="text-xs text-brand-orange font-black mt-0.5">{formatMoney(line.price * line.qty)}</p>
              {review.warnings[line.key] && !review.issues[line.key] && (
                <p role="status" className="mt-1 text-xs font-bold text-yellow-800">{review.warnings[line.key]}</p>
              )}
              {review.issues[line.key] && (
                <div role="alert" className="mt-1 text-xs font-bold text-red-600">
                  <p>{review.issues[line.key]!.message}{review.issues[line.key]!.kind === "options" ? " Quitalo y elegilo de nuevo desde el menú." : ""}</p>
                  <button type="button" onClick={() => setQty(line.key, 0)} aria-label={`Quitar ${line.name} del carrito`} className="mt-1 min-h-11 sm:min-h-0 underline">
                    Quitar del carrito
                  </button>
                </div>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setQty(line.key, line.qty - 1)}
                aria-label={`Quitar una unidad de ${line.name}`}
                className="w-10 h-10 sm:w-8 sm:h-8 rounded-full neumorphic neumorphic-hover flex items-center justify-center text-gray-600"
              >
                {line.qty === 1 ? <Trash2 size={14} aria-hidden /> : <Minus size={14} aria-hidden />}
              </button>
              <span className="w-5 text-center text-sm font-black text-gray-800">{line.qty}</span>
              <button
                type="button"
                onClick={() => setQty(line.key, line.qty + 1)}
                aria-label={`Agregar otra unidad de ${line.name}`}
                className="w-10 h-10 sm:w-8 sm:h-8 rounded-full bg-brand-orange text-white flex items-center justify-center"
              >
                <Plus size={14} aria-hidden />
              </button>
            </div>
          </li>
        ))}
      </ul>

      {picks.length > 0 && (
        <section aria-labelledby="sugerencias-title" className="neumorphic rounded-2xl p-5 space-y-3">
          <h3 id="sugerencias-title" className="font-headline text-sm font-black uppercase text-gray-800">¿Le sumás algo?</h3>
          <ul className="space-y-3">
            {picks.map((p) => (
              <li key={p.id} className="flex items-center gap-3">
                <div className="w-12 h-12 rounded-xl neumorphic-inset overflow-hidden relative shrink-0 flex items-center justify-center">
                  {p.image_url ? (
                    <Image src={p.image_url} alt="" fill sizes="48px" className="object-cover" />
                  ) : (
                    <ImageIcon size={18} className="text-gray-300" aria-hidden />
                  )}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-bold text-sm text-gray-800 truncate">{p.name}</p>
                  <p className="text-xs text-brand-orange font-black mt-0.5">{formatMoney(p.price)}</p>
                </div>
                <AddToCartButton variant="row" product={{ id: p.id, name: p.name, price: p.price, image_url: p.image_url }} disabled={paused} />
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="address-title" className="neumorphic rounded-2xl p-5 space-y-3">
        <h3 id="address-title" className="text-2xs font-bold text-gray-500 uppercase tracking-widest">
          Dirección de entrega
        </h3>

        {addresses.length > 0 && (
          <ul className="space-y-2" aria-label="Mis direcciones">
            {addresses.map((a) => (
              <li key={a.id}>
                <button
                  type="button"
                  aria-pressed={pickedAddressId === a.id}
                  onClick={() => { setPickedAddressId(a.id); setAddressConfirmed(false); }}
                  className={cn(
                    "w-full text-left flex items-start gap-3 px-3 py-3 min-h-11 rounded-xl transition-ui",
                    pickedAddressId === a.id ? "bg-brand-orange text-white" : "neumorphic-inset text-gray-700",
                  )}
                >
                  <MapPin size={18} className="shrink-0 mt-0.5" aria-hidden />
                  <span className="flex-1 min-w-0 text-sm">
                    <span className="flex flex-wrap items-center gap-x-2">
                      <span className="font-black">{a.label}</span>
                      {a.isDefault && <span className="text-2xs font-bold uppercase tracking-wider opacity-80">Principal</span>}
                    </span>
                    <span className="block font-bold break-words">{a.text}</span>
                    {deliveryDetails(a.form) && <span className="block text-xs opacity-80 break-words">{deliveryDetails(a.form)}</span>}
                  </span>
                </button>
              </li>
            ))}
            <li>
              <button
                type="button"
                aria-pressed={pickedAddressId === null}
                onClick={() => { setPickedAddressId(null); setAddressConfirmed(false); }}
                className={cn(
                  "w-full text-left flex items-center gap-3 px-3 py-3 min-h-11 rounded-xl text-sm font-bold transition-ui",
                  pickedAddressId === null ? "bg-brand-orange text-white" : "neumorphic-inset text-gray-600",
                )}
              >
                <Plus size={18} className="shrink-0" aria-hidden /> Usar otra dirección
              </button>
            </li>
          </ul>
        )}

        {!savedPicked && (
          <>
            <AddressSearchForm key={searchRun} form={form} onFormChange={changeForm} place={newPlace} onPlaceChange={changePlace} showSamples={showSamples} />

            {newPlace && (
              <div className="space-y-3">
                <h4 id="confirm-address-title" className="text-2xs font-bold text-gray-500 uppercase tracking-widest">Confirmá tus datos</h4>
                <AddressConfirmSummary
                  form={form}
                  place={newPlace}
                  coverage={
                    <p role="status" className={cn("text-xs font-bold", quoting ? "text-gray-500" : outOfZone ? "text-red-600" : "text-green-700")}>
                      {quoting ? "Revisando si llegamos..." : quote === null ? "No pudimos revisar la zona." : outOfZone ? "Todavía no llegamos a esta dirección." : "Llegamos a esta dirección."}
                    </p>
                  }
                />
                <label className="flex items-start gap-2 text-xs font-bold text-gray-700 min-h-11">
                  <input
                    type="checkbox"
                    required
                    checked={addressConfirmed}
                    onChange={(e) => setAddressConfirmed(e.target.checked)}
                    aria-describedby="confirm-address-title"
                    className="w-4 h-4 mt-0.5 shrink-0"
                  />
                  Confirmo que la dirección y el lugar del mapa son correctos
                </label>
              </div>
            )}

            <label className="flex items-center gap-2 text-xs font-bold text-gray-600 min-h-11">
              <input type="checkbox" checked={saveAsMine && !limitReached} disabled={limitReached} onChange={(e) => setSaveAsMine(e.target.checked)} className="w-4 h-4" />
              Guardar en mis direcciones
            </label>
            {limitReached ? (
              <p role="note" className="text-xs text-gray-500">
                Ya tenés {maxAddresses} direcciones guardadas. Borrá una desde <Link href="/cliente/perfil" className="font-bold text-[var(--app-accent-text)] underline">tu perfil</Link> para guardar otra.
              </p>
            ) : (
              saveAsMine && (
                <div>
                  <label htmlFor="addr-label" className="block text-2xs font-bold text-gray-500 uppercase tracking-widest mb-1.5">Nombre (opcional)</label>
                  <input
                    id="addr-label"
                    type="text"
                    value={addressLabel}
                    maxLength={ADDRESS_LABEL_MAX}
                    onChange={(e) => setAddressLabel(e.target.value)}
                    placeholder="Ej. Casa, Trabajo"
                    className="w-full px-3 py-3 rounded-xl neumorphic-inset text-sm text-gray-700 placeholder-gray-500 outline-none focus:ring-2 focus:ring-brand-orange/40"
                  />
                </div>
              )
            )}
          </>
        )}

        {address && (
          <p
            role="status"
            className={cn("text-xs font-medium", outOfZone || belowMin ? "text-red-600 font-bold" : "text-gray-500")}
          >
            {quoting && "Calculando el envío..."}
            {!quoting && quote?.covered === false && quote.reason}
            {!quoting && belowMin && `El pedido mínimo para tu zona es ${formatMoney(minOrder)}.`}
            {!quoting && covered && !belowMin && `Entregamos en tu zona${covered.zone ? ` (${covered.zone})` : ""}.`}
            {!quoting && covered?.freeZoneAvailable && covered.fee > 0 && ` Tu dirección está fuera de la zona de envío gratis: tiene un recargo de envío de ${formatMoney(covered.fee)}.`}
            {!quoting && quote === null && "No pudimos calcular el envío. Probá de nuevo."}
          </p>
        )}
      </section>

      {scheduleDays.length > 0 && (
        <section className="neumorphic rounded-2xl p-5 space-y-3">
          <fieldset>
            <legend className="text-2xs font-bold text-gray-500 uppercase tracking-widest mb-3">Cuándo lo querés</legend>
            <div className="grid grid-cols-2 gap-2">
              {([["asap", "Lo antes posible"], ["later", "Programar para..."]] as const).map(([value, label]) => (
                <label
                  key={value}
                  className={cn(
                    "relative cursor-pointer flex items-center justify-center gap-1.5 text-center px-2 py-3 min-h-11 rounded-xl text-xs font-bold transition-ui",
                    value === "asap" && closedText !== null && "opacity-50 cursor-not-allowed",
                    when === value
                      ? "bg-brand-orange text-white"
                      : "neumorphic-inset text-gray-600",
                  )}
                >
                  <input
                    type="radio"
                    name="when"
                    value={value}
                    checked={when === value}
                    disabled={value === "asap" && closedText !== null}
                    onChange={() => setWhen(value)}
                    className="sr-only"
                  />
                  {value === "later" && <CalendarClock size={14} aria-hidden />}
                  {label}
                </label>
              ))}
            </div>
            {closedText !== null && (
              <p className="mt-2 text-xs text-gray-500">«Lo antes posible» no está disponible: el local está cerrado ahora.</p>
            )}
          </fieldset>

          {when === "later" && (
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="schedule-day" className="block text-2xs font-bold text-gray-500 uppercase tracking-widest mb-2">Día</label>
                <select
                  id="schedule-day"
                  value={day?.date ?? ""}
                  onChange={(e) => { setDayKey(e.target.value); setTimeValue(""); }}
                  className="w-full px-3 py-3 rounded-xl neumorphic-inset text-sm text-gray-700 outline-none focus:ring-2 focus:ring-brand-orange/40"
                >
                  {scheduleDays.map((d) => <option key={d.date} value={d.date}>{d.label}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="schedule-time" className="block text-2xs font-bold text-gray-500 uppercase tracking-widest mb-2">Hora</label>
                <select
                  id="schedule-time"
                  value={effectiveTime}
                  onChange={(e) => setTimeValue(e.target.value)}
                  disabled={daySlots.length === 0}
                  className="w-full px-3 py-3 rounded-xl neumorphic-inset text-sm text-gray-700 outline-none focus:ring-2 focus:ring-brand-orange/40 disabled:opacity-50"
                >
                  <option value="">Elegí la hora</option>
                  {daySlots.map((s) => <option key={s.value} value={s.value}>{s.time}</option>)}
                </select>
              </div>
              <p role="status" className="col-span-2 text-xs text-gray-500">
                {scheduledText
                  ? `Programado para ${scheduledText}. Empezamos a prepararlo un rato antes.`
                  : daySlots.length === 0
                    ? `No hay horarios disponibles ese día. Probá con otro día${methods.length > 1 ? " o con otra forma de pago" : ""}.`
                    : "Elegí un día y una hora de entrega."}
              </p>
            </div>
          )}
        </section>
      )}

      <section className="neumorphic rounded-2xl p-5 space-y-3">
        <fieldset>
          <legend className="text-2xs font-bold text-gray-500 uppercase tracking-widest mb-3">Forma de pago</legend>
          {methods.length === 0 ? (
            <p role="status" className="text-xs font-bold text-gray-600">
              El local no tiene medios de pago habilitados en este momento, así que por ahora no se puede pedir. Probá más tarde.
            </p>
          ) : (
            <div className={cn("grid gap-2", methods.length > 1 ? "grid-cols-2" : "grid-cols-1")}>
              {methods.map((method) => (
                <label
                  key={method}
                  className={cn(
                    "relative cursor-pointer flex flex-col items-center gap-1 text-center px-2 py-3 rounded-xl text-xs font-bold transition-ui",
                    payment === method
                      ? "bg-brand-orange text-white"
                      : "neumorphic-inset text-gray-600",
                  )}
                >
                  <input
                    type="radio"
                    name="payment"
                    value={method}
                    checked={payment === method}
                    onChange={() => setPayment(method)}
                    className="sr-only"
                  />
                  {method === "Mercado Pago" ? <CreditCard size={16} aria-hidden /> : <Banknote size={16} aria-hidden />}
                  {method}
                </label>
              ))}
            </div>
          )}
        </fieldset>

        {payOnline && (
          <p role="note" className="text-xs text-gray-500">
            Vas a pagar en Mercado Pago. Tu pedido se confirma y pasa a la cocina cuando se acredita el pago.
          </p>
        )}
        {payment === "Efectivo" && total > 0 && (
          <p role="note" className="text-xs text-gray-500">Pagás en efectivo al recibir el pedido.</p>
        )}

        <div>
          <label htmlFor="notes" className="block text-2xs font-bold text-gray-500 uppercase tracking-widest mb-2">
            Aclaraciones (opcional)
          </label>
          <textarea
            id="notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            maxLength={300}
            rows={2}
            placeholder="Ej. Sin cebolla, tocar timbre 3B"
            className="w-full px-4 py-3 rounded-xl neumorphic-inset text-sm text-gray-700 placeholder-gray-500 outline-none focus:ring-2 focus:ring-brand-orange/40 resize-none"
          />
        </div>
      </section>

      <section className="neumorphic rounded-2xl p-5 space-y-2 text-sm">
        <div className="flex justify-between text-gray-600"><span>Subtotal</span><span>{formatMoney(subtotal)}</span></div>
        {discount > 0 && reward && (
          <div className="flex justify-between text-green-700 font-bold">
            <span>Canje: {reward.nombre}</span><span>-{formatMoney(discount)}</span>
          </div>
        )}
        <div className="flex justify-between text-gray-600"><span>Envío</span><span>{formatMoney(fee)}</span></div>
        {scheduledText && (
          <div className="flex justify-between text-gray-600"><span>Entrega</span><span className="font-bold">Programado para {scheduledText}</span></div>
        )}
        {creditApplied > 0 && (
          <div className="flex justify-between text-green-700 font-bold">
            <span>Saldo a favor aplicado</span><span>-{formatMoney(creditApplied)}</span>
          </div>
        )}
        <div className="flex justify-between pt-3 border-t border-gray-200/60 font-headline font-black text-base text-gray-800">
          <span>Total</span><span className="text-brand-orange">{formatMoney(total)}</span>
        </div>
      </section>

      {error && (
        <div role="alert" className="text-xs font-bold text-red-600 px-3 py-2 rounded-lg bg-red-50 border border-red-100 flex items-center justify-between gap-2">
          <p>{error}</p>
          {!savedPicked && newPlace === null && isAddressSearchable(form) && (
            <button type="button" onClick={() => { setError(null); setSearchRun((n) => n + 1); }} aria-label="Buscar la dirección de nuevo" className="text-brand-orange flex items-center gap-1 min-h-11 shrink-0">
              <Search size={14} aria-hidden /> Buscar de nuevo
            </button>
          )}
        </div>
      )}

      <button
        type="button"
        onClick={confirm}
        disabled={submitting || paused || !canOrder}
        className="gb-btn w-full py-4 text-base"
      >
        {submitting ? <><Loader2 size={16} className="animate-spin" aria-hidden /> {payOnline ? "Abriendo el pago..." : "Confirmando..."}</> : <>{payOnline ? "Pagar con Mercado Pago" : "Confirmar pedido"} — {formatMoney(total)}</>}
      </button>
    </div>
  );
}
