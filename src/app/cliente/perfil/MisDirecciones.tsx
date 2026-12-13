"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, MapPin, Pencil, Plus, Star, Trash2 } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { buttonClasses } from "@/lib/buttonClasses";
import { deliveryDetails, EMPTY_ADDRESS_FORM, type AddressForm } from "@/lib/client-address";
import { guessAddressForm, MAX_SAVED_ADDRESSES, type SavedAddressView } from "@/lib/client-addresses-schema";
import { AddressCoverage } from "@/components/cliente/AddressCoverage";
import { AddressFormModal } from "./AddressFormModal";

interface Props {
  /** Dirección escrita en el local (Fudo) sin ubicación en el mapa: se ofrece confirmarla. */
  localAddress: string | null;
  showSamples: boolean;
}

interface Loaded {
  addresses: SavedAddressView[];
  max: number;
  defaultLocality: string;
}

type Editor = { editing: SavedAddressView | null; initialForm: AddressForm };

async function errorOf(res: Response, fallback: string): Promise<string> {
  const json = (await res.json().catch(() => ({}))) as { error?: string };
  return json.error ?? fallback;
}

/** «Mis direcciones» del perfil: hasta 5, una principal, con nombre (Casa, Trabajo...). */
export function MisDirecciones({ localAddress, showSamples }: Props) {
  const [data, setData] = useState<Loaded | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [toDelete, setToDelete] = useState<SavedAddressView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch("/api/client/addresses", { cache: "no-store" }).catch(() => null);
    if (!res?.ok) {
      setLoadError(true);
      return;
    }
    setLoadError(false);
    setData((await res.json()) as Loaded);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const addresses = data?.addresses ?? [];
  const max = data?.max ?? MAX_SAVED_ADDRESSES;
  const full = addresses.length >= max;
  const emptyForm: AddressForm = { ...EMPTY_ADDRESS_FORM, locality: data?.defaultLocality ?? "" };

  const makeDefault = async (a: SavedAddressView) => {
    setBusy(a.id);
    setActionError(null);
    const res = await fetch(`/api/client/addresses/${a.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ makeDefault: true }),
    }).catch(() => null);
    if (!res?.ok) setActionError(res ? await errorOf(res, "No pudimos cambiar la dirección principal.") : "No pudimos cambiar la dirección principal.");
    await load();
    setBusy(null);
  };

  const confirmDelete = async () => {
    if (!toDelete) return;
    setBusy(toDelete.id);
    setActionError(null);
    const res = await fetch(`/api/client/addresses/${toDelete.id}`, { method: "DELETE" }).catch(() => null);
    if (!res?.ok && res?.status !== 404) setActionError(res ? await errorOf(res, "No pudimos borrar la dirección.") : "No pudimos borrar la dirección.");
    setToDelete(null);
    await load();
    setBusy(null);
  };

  const saved = async () => {
    setEditor(null);
    await load();
  };

  return (
    <section aria-labelledby="mis-direcciones-title" className="neumorphic rounded-[2rem] p-5 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 id="mis-direcciones-title" className="font-headline font-black text-base text-gray-800">Mis direcciones</h3>
          <p className="text-xs text-gray-500 mt-0.5">Elegí una con un toque al hacer el pedido. Podés guardar hasta {max}.</p>
        </div>
        <button
          type="button"
          onClick={() => setEditor({ editing: null, initialForm: emptyForm })}
          disabled={data === null || full}
          className={buttonClasses("secondary", "sm")}
        >
          <Plus size={14} aria-hidden /> Agregar
        </button>
      </div>

      {data === null && !loadError && (
        <p role="status" className="text-xs text-gray-500 flex items-center gap-1.5">
          <Loader2 size={14} className="animate-spin" aria-hidden /> Cargando tus direcciones...
        </p>
      )}
      {loadError && (
        <div className="flex items-center justify-between gap-2">
          <p role="alert" className="text-xs font-bold text-red-600">No pudimos cargar tus direcciones.</p>
          <button type="button" onClick={() => void load()} className="text-xs font-bold text-brand-orange min-h-11 px-2">Reintentar</button>
        </div>
      )}
      {full && <p role="note" className="text-xs text-gray-500">Llegaste al máximo de {max} direcciones. Borrá una para agregar otra.</p>}
      {actionError && <p role="alert" className="text-xs font-bold text-red-600">{actionError}</p>}

      {data !== null && addresses.length === 0 && (
        <div className="neumorphic-inset rounded-2xl p-4 text-center space-y-3">
          {localAddress ? (
            <>
              <p className="text-[11px] font-bold text-gray-500 uppercase tracking-widest">Dirección cargada en el local</p>
              <p className="text-sm font-bold text-gray-800 break-words">{localAddress}</p>
              <p className="text-xs text-gray-500">Todavía no la ubicamos en el mapa, así que no la podemos usar en tus pedidos.</p>
              <button type="button" onClick={() => setEditor({ editing: null, initialForm: guessAddressForm(localAddress, data.defaultLocality) })} className={buttonClasses("primary", "sm")}>
                <MapPin size={14} aria-hidden /> Confirmar en el mapa
              </button>
            </>
          ) : (
            <>
              <MapPin size={22} className="mx-auto text-gray-400" aria-hidden />
              <p className="text-sm font-bold text-gray-600">Todavía no guardaste ninguna dirección</p>
              <p className="text-xs text-gray-500">Agregá la de tu casa o tu trabajo y pedí más rápido.</p>
            </>
          )}
        </div>
      )}

      {addresses.length > 0 && (
        <ul className="space-y-3">
          {addresses.map((a) => (
            <li key={a.id} className="neumorphic-inset rounded-2xl p-3 space-y-2">
              <div className="flex items-start gap-3">
                <MapPin size={18} className="shrink-0 mt-0.5 text-brand-orange" aria-hidden />
                <div className="flex-1 min-w-0 text-sm text-gray-800">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-black break-words">{a.label}</span>
                    {a.isDefault && <span className="badge-orange text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full">Principal</span>}
                  </p>
                  <p className="font-bold break-words">{a.text}</p>
                  {deliveryDetails(a.form) && <p className="text-xs text-gray-500 mt-0.5 break-words">{deliveryDetails(a.form)}</p>}
                  <div className="mt-1"><AddressCoverage lat={a.lat} lng={a.lng} /></div>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2">
                {!a.isDefault && (
                  <button type="button" onClick={() => void makeDefault(a)} disabled={busy !== null} className="inline-flex items-center gap-1.5 px-3 min-h-11 text-xs font-bold text-[var(--app-accent-text)] disabled:opacity-50">
                    {busy === a.id ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <Star size={14} aria-hidden />} Hacer principal
                  </button>
                )}
                <button type="button" onClick={() => setEditor({ editing: a, initialForm: a.form })} aria-label={`Editar la dirección ${a.label}`} className={buttonClasses("icon", "md")}>
                  <Pencil size={16} aria-hidden />
                </button>
                <button type="button" onClick={() => setToDelete(a)} disabled={busy !== null} aria-label={`Borrar la dirección ${a.label}`} className={buttonClasses("icon", "md")}>
                  <Trash2 size={16} aria-hidden />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {editor && (
        <AddressFormModal
          key={editor.editing?.id ?? "nueva"}
          editing={editor.editing}
          initialForm={editor.initialForm}
          hasOthers={addresses.length > 0}
          showSamples={showSamples}
          onClose={() => setEditor(null)}
          onSaved={() => void saved()}
        />
      )}

      <Modal
        open={toDelete !== null}
        onClose={() => setToDelete(null)}
        title="¿Borrar esta dirección?"
        description={toDelete ? `${toDelete.label}: ${toDelete.text}. Tus pedidos anteriores no cambian.` : undefined}
        size="sm"
        footer={
          <>
            <button type="button" onClick={() => setToDelete(null)} className={buttonClasses("secondary", "md")}>Cancelar</button>
            <button type="button" onClick={() => void confirmDelete()} disabled={busy !== null} className={buttonClasses("danger", "md")}>
              {busy !== null ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <Trash2 size={16} aria-hidden />} Borrar
            </button>
          </>
        }
      >
        {toDelete?.isDefault && addresses.length > 1 && <p className="text-xs text-gray-500">Era tu dirección principal: va a pasar a serlo la que usaste más recientemente.</p>}
      </Modal>
    </section>
  );
}
