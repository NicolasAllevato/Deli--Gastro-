"use client";

import { useEffect, useRef, useState } from "react";
import { Loader2, Search } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { buttonClasses } from "@/lib/buttonClasses";
import { cn } from "@/lib/cn";
import { isAddressSearchable, normalizeAddressForm, type AddressForm } from "@/lib/client-address";
import { ADDRESS_LABEL_MAX, labelOrDefault, type SavedAddressView } from "@/lib/client-addresses-schema";
import { needsAddressConfirmation } from "@/lib/address-confidence";
import { AddressSearchForm, type Place } from "@/components/cliente/AddressSearchForm";
import { AddressCoverage } from "@/components/cliente/AddressCoverage";
import { AddressConfirmSummary } from "@/components/cliente/AddressConfirmSummary";

const LABEL_SUGGESTIONS = ["Casa", "Trabajo"] as const;

interface Props {
  /** null = alta; con una dirección = edición. */
  editing: SavedAddressView | null;
  /** Formulario con el que se abre un alta (por ejemplo, la dirección que cargó el local). */
  initialForm: AddressForm;
  /** Hay otras guardadas: se puede elegir cuál es la principal. */
  hasOthers: boolean;
  showSamples: boolean;
  onClose: () => void;
  onSaved: () => void;
}

/**
 * Alta y edición de una dirección guardada (el formulario y la búsqueda en el mapa son los del carrito). Primero se verifica en el
 * mapa y después el cliente confirma sus datos en un segundo paso; solo se guarda al confirmar. Editar solo el nombre, el piso, las
 * referencias o la principal guarda directo.
 */
export function AddressFormModal({ editing, initialForm, hasOthers, showSamples, onClose, onSaved }: Props) {
  const [form, setForm] = useState<AddressForm>(editing ? editing.form : initialForm);
  const [place, setPlace] = useState<Place | null>(editing ? { label: editing.text, lat: editing.lat, lng: editing.lng } : null);
  const [label, setLabel] = useState(editing?.label ?? "");
  const [makeDefault, setMakeDefault] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searchRun, setSearchRun] = useState(0);
  const [step, setStep] = useState<"edit" | "confirm">("edit");
  const confirmHeadingRef = useRef<HTMLHeadingElement>(null);
  const stepChanged = useRef(false);

  const ready = place !== null && isAddressSearchable(form) && !saving;
  const needsConfirm =
    place !== null && needsAddressConfirmation(editing ? { form: editing.form, lat: editing.lat, lng: editing.lng } : null, { form, lat: place.lat, lng: place.lng });

  // El foco acompaña el cambio de paso: al título del resumen al confirmar y, al corregir, al primer campo.
  useEffect(() => {
    if (!stepChanged.current) {
      stepChanged.current = true;
      return;
    }
    if (step === "confirm") confirmHeadingRef.current?.focus();
    else document.getElementById("perfil-addr-street")?.focus();
  }, [step]);

  const save = async () => {
    if (!place) return;
    setSaving(true);
    setError(null);
    try {
      const body = {
        label: label.trim() || undefined,
        form: normalizeAddressForm(form),
        lat: place.lat,
        lng: place.lng,
        proof: place.proof,
        verified: place.verified,
        mapLabel: place.proof || place.verified !== undefined ? place.label : undefined,
        ...(makeDefault ? { makeDefault: true } : {}),
      };
      const res = await fetch(editing ? `/api/client/addresses/${editing.id}` : "/api/client/addresses", {
        method: editing ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
        if (json.code === "address_unverified") {
          setPlace(null);
          setStep("edit");
        }
        throw new Error(json.error ?? "No pudimos guardar la dirección.");
      }
      onSaved();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No pudimos guardar la dirección.");
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={saving ? () => undefined : onClose}
      title={editing ? "Editar dirección" : "Agregar dirección"}
      size="md"
      footer={
        step === "confirm" ? (
          <>
            <button type="button" onClick={() => { setError(null); setStep("edit"); }} disabled={saving} className={buttonClasses("secondary", "md")}>Corregir</button>
            <button type="button" onClick={save} disabled={!ready} className={buttonClasses("primary", "md")}>
              {saving ? <><Loader2 size={16} className="animate-spin" aria-hidden /> Guardando...</> : "Está bien, guardar"}
            </button>
          </>
        ) : (
          <>
            <button type="button" onClick={onClose} disabled={saving} className={buttonClasses("secondary", "md")}>Cancelar</button>
            <button
              type="button"
              onClick={needsConfirm ? () => { setError(null); setStep("confirm"); } : save}
              disabled={!ready}
              className={buttonClasses("primary", "md")}
            >
              {saving ? <><Loader2 size={16} className="animate-spin" aria-hidden /> Guardando...</> : needsConfirm ? "Continuar" : "Guardar dirección"}
            </button>
          </>
        )
      }
    >
      {step === "confirm" && place && (
        <div className="space-y-3 pb-1">
          <h3 ref={confirmHeadingRef} tabIndex={-1} className="font-headline font-black text-base text-gray-800 outline-none">Confirmá tus datos</h3>
          <AddressConfirmSummary form={form} place={place} name={labelOrDefault(label)} coverage={<AddressCoverage lat={place.lat} lng={place.lng} />} />
          {makeDefault && <p className="text-xs font-bold text-gray-600">Va a ser tu dirección principal.</p>}
          {error && <p role="alert" className="text-xs font-bold text-red-600 px-3 py-2 rounded-lg bg-red-50 border border-red-100">{error}</p>}
        </div>
      )}
      {step === "edit" && (
        <div className="space-y-4 pb-1">
          <div>
            <label htmlFor="addr-label" className="block text-[11px] font-bold text-gray-500 uppercase tracking-widest mb-1.5">Nombre (opcional)</label>
            <input
              id="addr-label"
              type="text"
              value={label}
              maxLength={ADDRESS_LABEL_MAX}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Ej. Casa, Trabajo, Lo de mamá"
              className="w-full px-3 py-3 rounded-xl neumorphic-inset text-sm text-gray-700 placeholder-gray-500 outline-none focus:ring-2 focus:ring-brand-orange/40"
            />
            <div className="flex gap-2 mt-2">
              {LABEL_SUGGESTIONS.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setLabel(s)}
                  aria-pressed={label === s}
                  className={cn("px-4 min-h-11 rounded-full text-xs font-bold transition-all", label === s ? "bg-brand-orange text-white" : "neumorphic-inset text-gray-600")}
                >
                  {s}
                </button>
              ))}
            </div>
          </div>

          <AddressSearchForm key={searchRun} form={form} onFormChange={setForm} place={place} onPlaceChange={setPlace} showSamples={showSamples} idPrefix="perfil-addr" />
          {place && <AddressCoverage lat={place.lat} lng={place.lng} />}

          {hasOthers && !editing?.isDefault && (
            <label className="flex items-center gap-2 text-xs font-bold text-gray-600 min-h-11">
              <input type="checkbox" checked={makeDefault} onChange={(e) => setMakeDefault(e.target.checked)} className="w-4 h-4" />
              Hacerla mi dirección principal
            </label>
          )}

          {error && (
            <div role="alert" className="text-xs font-bold text-red-600 px-3 py-2 rounded-lg bg-red-50 border border-red-100 flex items-center justify-between gap-2">
              <p>{error}</p>
              {place === null && isAddressSearchable(form) && (
                <button type="button" onClick={() => { setError(null); setSearchRun((n) => n + 1); }} aria-label="Buscar la dirección de nuevo" className="text-brand-orange flex items-center gap-1 min-h-11 shrink-0">
                  <Search size={14} aria-hidden /> Buscar de nuevo
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
