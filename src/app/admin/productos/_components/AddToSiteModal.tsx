"use client";

import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { Switch } from "@/components/ui/Switch";
import type { SiteChannel } from "@/lib/gambeta/product-channels";
import { normalizeSearch } from "@/lib/catalog/search";
import type { Product } from "@/types/catalog";
import type { SiteSection } from "./useSiteChannels";

interface Props {
  product: Product;
  categoryName: string | undefined;
  sections: readonly SiteSection[];
  onClose: () => void;
  onAdd: (sectionId: string, channels: SiteChannel[]) => Promise<void>;
}

const serves = (section: SiteSection, channel: SiteChannel): boolean => section.channel !== "salon" && section.channel !== "delivery" ? true : section.channel === channel;

/** Suma al sitio un producto que todavía no está: en qué cartas y en qué sección. */
export function AddToSiteModal({ product, categoryName, sections, onClose, onAdd }: Props) {
  const [salon, setSalon] = useState(false);
  const [delivery, setDelivery] = useState(true);
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const channels: SiteChannel[] = [...(salon ? ["salon" as const] : []), ...(delivery ? ["delivery" as const] : [])];
  const options = sections.filter((s) => channels.some((c) => serves(s, c)));
  const suggested = options.find((s) => categoryName && normalizeSearch(s.name) === normalizeSearch(categoryName))?.id ?? "";
  const section = options.some((s) => s.id === picked) ? picked! : suggested;
  const problem = product.price <= 0 ? "Falta el precio. Cargalo en Fudo y volvé." : !product.is_active ? "Está pausado en Fudo: no se va a ver hasta que lo actives allá." : null;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await onAdd(section, channels);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No se pudo agregar.");
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={() => { if (!busy) onClose(); }}
      title={`Agregar «${product.name}» al sitio`}
      footer={
        <>
          <Button variant="secondary" type="button" onClick={onClose} disabled={busy}>Cancelar</Button>
          <Button type="button" onClick={() => void submit()} loading={busy} disabled={busy || !section || channels.length === 0 || product.price <= 0}>Agregar y publicar</Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="text-sm text-gray-600">Precio: <strong>${product.price.toLocaleString("es-AR")}</strong>{product.fudo_id != null && " (viene de Fudo)"}</p>
        {problem && <p role="note" className="badge-yellow text-xs font-bold px-3 py-2 rounded-lg">{problem}</p>}
        <div className="flex flex-col gap-3">
          <Switch checked={salon} onChange={setSalon} label="Salón" />
          <Switch checked={delivery} onChange={setDelivery} label="Delivery" />
        </div>
        <label className="flex flex-col gap-1 text-sm font-bold text-gray-700">
          ¿En qué sección de la carta va?
          <select value={section} onChange={(e) => setPicked(e.target.value)} className="w-full px-3 py-2 rounded-xl neumorphic-inset text-sm text-gray-800 outline-none focus:ring-2 focus:ring-brand-orange/40">
            <option value="" disabled>Elegí una sección</option>
            {options.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        {error && (
          <p role="alert" className="text-xs font-bold text-red-600">
            {error} <Link href="/admin/sitio" className="underline">Abrir Sitio web</Link>
          </p>
        )}
      </div>
    </Modal>
  );
}
