"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2, MapPin, Search } from "lucide-react";
import { SAMPLE_ADDRESSES } from "@/lib/restaurant";
import { readableMapLabel } from "@/lib/address-confidence";
import {
  ADDRESS_LIMITS,
  formatAddressText,
  geocodeQuery,
  isAddressSearchable,
  type AddressForm,
} from "@/lib/client-address";

/** Punto ubicado en el mapa para una dirección. */
export interface Place {
  label: string;
  lat: number;
  lng: number;
  /** Firma del servidor sobre este punto y la búsqueda que lo ubicó; sin ella el servidor no acepta una dirección nueva. */
  proof?: string;
  /** Coincidencia única y confiable del mapa; false = el cliente la eligió entre candidatos. Solo vale con `proof`. */
  verified?: boolean;
}

async function readError(res: Response, fallback: string): Promise<string> {
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  return json.error ?? fallback;
}

interface Props {
  form: AddressForm;
  onFormChange: (next: AddressForm) => void;
  place: Place | null;
  onPlaceChange: (place: Place | null) => void;
  /** Direcciones de ejemplo para probar sin buscar (solo modo demo). */
  showSamples: boolean;
  /** Prefijo de los ids de los campos, para que no choquen si hay dos formularios en la página. */
  idPrefix?: string;
}

/**
 * Formulario de dirección en campos con búsqueda automática en el mapa. Lo comparten el carrito y «Mis direcciones»:
 * calle, altura y localidad definen el punto; piso, entre calles y referencias no cambian la búsqueda.
 */
export function AddressSearchForm({ form, onFormChange, place, onPlaceChange, showSamples, idPrefix = "addr" }: Props) {
  const [candidates, setCandidates] = useState<Place[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);

  const searchKey = isAddressSearchable(form) ? geocodeQuery(form) : null;

  const onPlaceRef = useRef(onPlaceChange);
  const placeRef = useRef(place);
  useEffect(() => {
    onPlaceRef.current = onPlaceChange;
    placeRef.current = place;
  });
  // Al editar una dirección ya ubicada no se la vuelve a buscar mientras no cambien calle, altura o localidad.
  const [keptKey] = useState<string | null>(() => (place ? searchKey : null));

  // Se busca solo, un instante después de dejar de tipear: Nominatim pide no consultar en cada tecla.
  useEffect(() => {
    if (searchKey === null || (placeRef.current !== null && searchKey === keptKey)) return;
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
          onPlaceRef.current(found.match);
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
  }, [searchKey, retry, keptKey]);

  const setField = (key: keyof AddressForm, value: string) => {
    onFormChange({ ...form, [key]: value });
    if (key === "street" || key === "number" || key === "locality") {
      onPlaceChange(null);
      setCandidates([]);
      setSearchError(null);
    }
  };

  return (
    <>
      <div className="grid grid-cols-3 gap-2">
        <AddressField id={`${idPrefix}-street`} label="Calle" required className="col-span-2" value={form.street} maxLength={ADDRESS_LIMITS.street} autoComplete="address-line1" onChange={(v) => setField("street", v)} />
        <AddressField id={`${idPrefix}-number`} label="Altura" required inputMode="numeric" value={form.number} maxLength={ADDRESS_LIMITS.number} onChange={(v) => setField("number", v)} />
        <AddressField id={`${idPrefix}-floor`} label="Piso / Depto" value={form.floor} maxLength={ADDRESS_LIMITS.floor} autoComplete="address-line2" onChange={(v) => setField("floor", v)} />
        <AddressField id={`${idPrefix}-locality`} label="Localidad" required className="col-span-2" value={form.locality} maxLength={ADDRESS_LIMITS.locality} autoComplete="address-level2" onChange={(v) => setField("locality", v)} />
        <AddressField id={`${idPrefix}-between`} label="Entre calles" className="col-span-3" value={form.between} maxLength={ADDRESS_LIMITS.between} onChange={(v) => setField("between", v)} />
        <AddressField id={`${idPrefix}-notes`} label="Referencias" className="col-span-3" placeholder="Ej. Portón negro, timbre 3B" value={form.notes} maxLength={ADDRESS_LIMITS.notes} onChange={(v) => setField("notes", v)} />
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
      {place && !searching && (
        <p role="status" className="text-xs font-bold text-green-700 flex items-center gap-1.5">
          <MapPin size={14} aria-hidden />
          {place.verified === false ? `Elegiste este lugar del mapa: ${readableMapLabel(place.label) || formatAddressText(form)}` : `Ubicamos tu dirección: ${formatAddressText(form)}`}
        </p>
      )}

      {(candidates.length > 0 || showSamples) && !place && (
        <ul className="space-y-1.5" aria-label="Direcciones encontradas">
          {candidates.length > 0 && <li className="text-xs text-gray-500">Encontramos varias. Elegí la tuya:</li>}
          {[...candidates, ...(showSamples ? SAMPLE_ADDRESSES.map((a): Place => ({ label: a.address, lat: a.lat, lng: a.lng, verified: a.unverified !== true })) : [])].map((p) => (
            <li key={`${p.lat},${p.lng},${p.label}`}>
              <button
                type="button"
                onClick={() => onPlaceChange(p)}
                className="w-full text-left px-3 py-2 rounded-xl text-xs neumorphic-inset text-gray-600 min-h-11"
              >
                {p.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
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

export function AddressField({ id, label, value, maxLength, onChange, required, className, placeholder, inputMode, autoComplete }: AddressFieldProps) {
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
