"use client";

import { useEffect, useMemo, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Banknote, CalendarClock, CreditCard, Gift, ImageIcon, Loader2, MapPin, Minus, Plus, Search, ShoppingBag, Trash2, X } from "lucide-react";
import { formatMoney, REWARDS } from "@/lib/orders";
import type { CheckoutMethod } from "@/lib/payments/methods";
import { applyReward } from "@/lib/rewards";
import { SAMPLE_ADDRESSES } from "@/lib/restaurant";
import type { DeliveryQuote } from "@/lib/zones";
import { describeScheduled, type ScheduleDay } from "@/lib/scheduling";
import { buttonClasses } from "@/lib/buttonClasses";
import { cn } from "@/lib/cn";
import { pickSuggestions, type Suggestion } from "@/lib/catalog/category-order";
import { AddToCartButton } from "../_components/AddToCartButton";
import { apiOptions, describeCartOptions } from "@/lib/cart-line";
import {
  ADDRESS_LIMITS,
  deliveryDetails,
  EMPTY_ADDRESS_FORM,
  formatAddressText,
  geocodeQuery,
  isAddressSearchable,
  normalizeAddressForm,
  type AddressForm,
} from "@/lib/client-address";
import { useCart } from "../_components/CartProvider";

/** Dirección guardada del cliente con su coordenada: se usa sin buscarla de nuevo. */
export interface SavedAddress {
  form: AddressForm;
  text: string;
  lat: number;
  lng: number;
}

interface Props {
  savedAddress: SavedAddress | null;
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
  /** Anticipación mínima (minutos) para pagar con Mercado Pago un pedido programado. */
  mercadoPagoLeadMin: number;
}

interface Place {
  label: string;
  lat: number;
  lng: number;
}

async function readError(res: Response, fallback: string): Promise<string> {
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  return json.error ?? fallback;
}

export default function CheckoutClient({ savedAddress, defaultLocality, paused, showSamples, points, credit, productCategories, suggestions, methods, scheduleDays, mercadoPagoLeadMin }: Props) {
  const router = useRouter();
  const { lines, subtotal, setQty, clear, rewardId, setReward } = useCart();
  const picks = useMemo(() => pickSuggestions(suggestions, lines), [suggestions, lines]);

  const [usingSaved, setUsingSaved] = useState(savedAddress !== null);
  const [form, setForm] = useState<AddressForm>({ ...EMPTY_ADDRESS_FORM, locality: defaultLocality });
  const [saveAsMine, setSaveAsMine] = useState(true);
  const [candidates, setCandidates] = useState<Place[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [address, setAddress] = useState<Place | null>(savedAddress ? { label: savedAddress.text, lat: savedAddress.lat, lng: savedAddress.lng } : null);
  const [quote, setQuote] = useState<DeliveryQuote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [picked, setPayment] = useState<CheckoutMethod | null>(null);
  const payment = picked !== null && methods.includes(picked) ? picked : (methods[0] ?? null);
  const [notes, setNotes] = useState("");
  const [when, setWhen] = useState<"asap" | "later">("asap");
  const [dayKey, setDayKey] = useState(scheduleDays[0]?.date ?? "");
  const [timeValue, setTimeValue] = useState("");
  const [renderedAt] = useState(() => Date.now());
  const [submitting, setSubmitting] = useState(false);
  const [placed, setPlaced] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Cada vez que cambia la dirección, el servidor calcula cobertura y envío.
  useEffect(() => {
    if (!address) return;
    let cancelled = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setQuoting(true);
    fetch("/api/client/quote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lat: address.lat, lng: address.lng }),
    })
      .then((res) => (res.ok ? (res.json() as Promise<DeliveryQuote>) : null))
      .then((q) => { if (!cancelled) setQuote(q); })
      .catch(() => { if (!cancelled) setQuote(null); })
      .finally(() => { if (!cancelled) setQuoting(false); });
    return () => { cancelled = true; };
  }, [address]);

  const pickAddress = (place: Place) => {
    setQuote(null);
    setAddress(place);
  };

  // Calle, altura y localidad definen el punto; el resto (piso, entre calles, referencias) no cambia la búsqueda.
  const searchKey = !usingSaved && isAddressSearchable(form) ? geocodeQuery(form) : null;

  // Se busca solo, un instante después de dejar de tipear: Nominatim pide no consultar en cada tecla.
  useEffect(() => {
    if (searchKey === null) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSearching(true);
      setSearchError(null);
      try {
        const res = await fetch(`/api/geocode?match=1&q=${encodeURIComponent(searchKey)}`, { cache: "no-store" });
        if (!res.ok) throw new Error(await readError(res, "No pudimos buscar la dirección."));
        const found = (await res.json()) as { match: Place | null; candidates: Place[] };
        if (cancelled) return;
        if (found.match) {
          setCandidates([]);
          pickAddress(found.match);
        } else {
          setCandidates(found.candidates);
          if (found.candidates.length === 0) setSearchError("No encontramos esa dirección. Revisá la calle, la altura y la localidad.");
        }
      } catch (e: unknown) {
        if (cancelled) return;
        setCandidates([]);
        setSearchError(e instanceof Error ? e.message : "No pudimos buscar la dirección.");
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 900);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      setSearching(false);
    };
  }, [searchKey, retry]);

  const setField = (key: keyof AddressForm, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    if (key === "street" || key === "number" || key === "locality") {
      setAddress(null);
      setQuote(null);
      setCandidates([]);
      setSearchError(null);
    }
  };

  const useOtherAddress = () => {
    setUsingSaved(false);
    setAddress(null);
    setQuote(null);
  };

  // Programar: con Mercado Pago el horario necesita más anticipación (el link de pago tiene que seguir vigente).
  const daySlots = (scheduleDays.find((d) => d.date === dayKey)?.slots ?? []).filter(
    (s) => payment !== "Mercado Pago" || Date.parse(s.iso) - renderedAt >= mercadoPagoLeadMin * 60_000,
  );
  const chosenSlot = when === "later" ? (daySlots.find((s) => s.value === timeValue) ?? null) : null;
  const scheduleMissing = when === "later" && chosenSlot === null;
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
  const total = payable - creditApplied;
  // Con el saldo cubriendo todo no hay nada que pagar: no se abre Mercado Pago.
  const payOnline = payment === "Mercado Pago" && total > 0;
  const canOrder = payment !== null && address !== null && covered !== null && !belowMin && !quoting && !rewardBlocked && !scheduleMissing;

  const confirm = async () => {
    if (!address) return;
    // Una dirección de ejemplo (demo) se elige sin completar el formulario: va solo el punto, sin partes.
    const sentForm = usingSaved && savedAddress ? savedAddress.form : isAddressSearchable(form) ? form : null;
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/client/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: lines.map((l) => ({ productId: l.id, qty: l.qty, options: apiOptions(l.options) })),
          address: { address: address.label, lat: address.lat, lng: address.lng },
          addressForm: sentForm ? normalizeAddressForm(sentForm) : undefined,
          saveAddress: !usingSaved && saveAsMine && sentForm !== null,
          paymentMethod: payment,
          notes: notes.trim() || undefined,
          rewardId: reward?.id,
          scheduledFor: chosenSlot?.value,
        }),
      });
      const json = (await res.json()) as { id?: string; paymentUrl?: string; intentId?: string; error?: string; code?: string };
      if (!res.ok) {
        // Los medios cambiaron desde que se abrió el carrito: se vuelven a pedir al servidor.
        if (json.code === "payment_not_supported") router.refresh();
        throw new Error(json.error ?? "No se pudo crear el pedido.");
      }

      // Mercado Pago: el pedido se crea cuando se acredita el pago. Se limpia el carrito y se va a pagar.
      if (json.paymentUrl) {
        setPlaced(true);
        clear();
        window.location.assign(json.paymentUrl);
        return;
      }

      if (!json.id) throw new Error("No se pudo crear el pedido.");
      setPlaced(true);
      clear();
      router.push(`/cliente/pedidos/${json.id}`);
      router.refresh();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No se pudo crear el pedido.");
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
        <h3 id="address-title" className="text-[11px] font-bold text-gray-500 uppercase tracking-widest">
          Dirección de entrega
        </h3>

        {usingSaved && savedAddress ? (
          <div className="flex items-start gap-3">
            <MapPin size={18} className="shrink-0 mt-0.5 text-brand-orange" aria-hidden />
            <div className="flex-1 min-w-0 text-sm text-gray-800">
              <p className="font-bold">{savedAddress.text}</p>
              {deliveryDetails(savedAddress.form) && <p className="text-xs text-gray-500 mt-0.5">{deliveryDetails(savedAddress.form)}</p>}
            </div>
            <button type="button" onClick={useOtherAddress} className="text-xs font-bold text-[var(--app-accent-text)] underline shrink-0 min-h-10">
              Usar otra dirección
            </button>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-3 gap-2">
              <AddressField id="addr-street" label="Calle" required className="col-span-2" value={form.street} maxLength={ADDRESS_LIMITS.street} autoComplete="address-line1" onChange={(v) => setField("street", v)} />
              <AddressField id="addr-number" label="Altura" required inputMode="numeric" value={form.number} maxLength={ADDRESS_LIMITS.number} onChange={(v) => setField("number", v)} />
              <AddressField id="addr-floor" label="Piso / Depto" value={form.floor} maxLength={ADDRESS_LIMITS.floor} autoComplete="address-line2" onChange={(v) => setField("floor", v)} />
              <AddressField id="addr-locality" label="Localidad" required className="col-span-2" value={form.locality} maxLength={ADDRESS_LIMITS.locality} autoComplete="address-level2" onChange={(v) => setField("locality", v)} />
              <AddressField id="addr-between" label="Entre calles" className="col-span-3" value={form.between} maxLength={ADDRESS_LIMITS.between} onChange={(v) => setField("between", v)} />
              <AddressField id="addr-notes" label="Referencias" className="col-span-3" placeholder="Ej. Portón negro, timbre 3B" value={form.notes} maxLength={ADDRESS_LIMITS.notes} onChange={(v) => setField("notes", v)} />
            </div>

            {searching && (
              <p role="status" className="text-xs text-gray-500 flex items-center gap-1.5">
                <Loader2 size={14} className="animate-spin" aria-hidden /> Buscando la dirección...
              </p>
            )}
            {searchError && (
              <div className="flex items-center justify-between gap-2">
                <p role="alert" className="text-xs font-bold text-red-600">{searchError}</p>
                <button type="button" onClick={() => setRetry((n) => n + 1)} aria-label="Buscar la dirección de nuevo" className="text-xs font-bold text-brand-orange flex items-center gap-1 min-h-10">
                  <Search size={14} aria-hidden /> Reintentar
                </button>
              </div>
            )}
            {address && !searching && (
              <p role="status" className="text-xs font-bold text-green-700 flex items-center gap-1.5">
                <MapPin size={14} aria-hidden /> Ubicamos tu dirección: {formatAddressText(form)}
              </p>
            )}

            {(candidates.length > 0 || showSamples) && !address && (
              <ul className="space-y-1.5" aria-label="Direcciones encontradas">
                {candidates.length > 0 && <li className="text-xs text-gray-500">Encontramos varias. Elegí la tuya:</li>}
                {[...candidates, ...(showSamples ? SAMPLE_ADDRESSES.map((a) => ({ label: a.address, lat: a.lat, lng: a.lng })) : [])].map((place) => (
                  <li key={`${place.lat},${place.lng},${place.label}`}>
                    <button
                      type="button"
                      onClick={() => pickAddress(place)}
                      className="w-full text-left px-3 py-2 rounded-xl text-xs neumorphic-inset text-gray-600"
                    >
                      {place.label}
                    </button>
                  </li>
                ))}
              </ul>
            )}

            <label className="flex items-center gap-2 text-xs font-bold text-gray-600 min-h-10">
              <input type="checkbox" checked={saveAsMine} onChange={(e) => setSaveAsMine(e.target.checked)} />
              Guardar como mi dirección
            </label>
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
            <legend className="text-[11px] font-bold text-gray-500 uppercase tracking-widest mb-3">Cuándo lo querés</legend>
            <div className="grid grid-cols-2 gap-2">
              {([["asap", "Lo antes posible"], ["later", "Programar para..."]] as const).map(([value, label]) => (
                <label
                  key={value}
                  className={cn(
                    "relative cursor-pointer flex items-center justify-center gap-1.5 text-center px-2 py-3 rounded-xl text-xs font-bold transition-all",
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
                    onChange={() => setWhen(value)}
                    className="sr-only"
                  />
                  {value === "later" && <CalendarClock size={14} aria-hidden />}
                  {label}
                </label>
              ))}
            </div>
          </fieldset>

          {when === "later" && (
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="schedule-day" className="block text-[11px] font-bold text-gray-500 uppercase tracking-widest mb-2">Día</label>
                <select
                  id="schedule-day"
                  value={dayKey}
                  onChange={(e) => { setDayKey(e.target.value); setTimeValue(""); }}
                  className="w-full px-3 py-3 rounded-xl neumorphic-inset text-sm text-gray-700 outline-none focus:ring-2 focus:ring-brand-orange/40"
                >
                  {scheduleDays.map((d) => <option key={d.date} value={d.date}>{d.label}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="schedule-time" className="block text-[11px] font-bold text-gray-500 uppercase tracking-widest mb-2">Hora</label>
                <select
                  id="schedule-time"
                  value={timeValue}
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
          <legend className="text-[11px] font-bold text-gray-500 uppercase tracking-widest mb-3">Forma de pago</legend>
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
                    "relative cursor-pointer flex flex-col items-center gap-1 text-center px-2 py-3 rounded-xl text-xs font-bold transition-all",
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
          <label htmlFor="notes" className="block text-[11px] font-bold text-gray-500 uppercase tracking-widest mb-2">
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
        <p role="alert" className="text-xs font-bold text-red-600 px-3 py-2 rounded-lg bg-red-50 border border-red-100">{error}</p>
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

interface AddressFieldProps {
  id: string;
  label: string;
  value: string;
  maxLength: number;
  onChange: (value: string) => void;
  required?: boolean;
  className?: string;
  placeholder?: string;
  inputMode?: "numeric";
  autoComplete?: string;
}

function AddressField({ id, label, value, maxLength, onChange, required, className, placeholder, inputMode, autoComplete }: AddressFieldProps) {
  return (
    <div className={className}>
      <label htmlFor={id} className="block text-[11px] font-bold text-gray-500 uppercase tracking-widest mb-1.5">
        {label}{required && <span aria-hidden> *</span>}
      </label>
      <input
        id={id}
        type="text"
        value={value}
        required={required}
        maxLength={maxLength}
        inputMode={inputMode}
        autoComplete={autoComplete}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="w-full px-3 py-3 rounded-xl neumorphic-inset text-sm text-gray-700 placeholder-gray-500 outline-none focus:ring-2 focus:ring-brand-orange/40"
      />
    </div>
  );
}
