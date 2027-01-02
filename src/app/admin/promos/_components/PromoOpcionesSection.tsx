"use client";

import { isIncludedGroup } from "@/lib/promo-options";
import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, ChevronDown, Save } from "lucide-react";
import { PromoOpcionesEditor, type CatalogEntry, type DraftGroup } from "./PromoOpcionesEditor";

interface ApiPromo {
  fudo_id: number;
  name: string;
  groups: Array<{ id: number; name: string; quantity: number; items: Array<{ fudo_id: number; name: string; active: boolean }> }>;
  fudo_groups: Array<{ name: string; min: number | null; max: number | null }>;
  problems: Array<{ groupName: string; message: string }>;
}
interface ApiData { promos: ApiPromo[]; catalog: CatalogEntry[] }

const toDraft = (p: ApiPromo): DraftGroup[] => p.groups.map((g) => ({ key: String(g.id), id: g.id, name: g.name, quantity: g.quantity, items: g.items }));

function PromoCard({ promo, catalog, onSaved }: { promo: ApiPromo; catalog: readonly CatalogEntry[]; onSaved: (data: ApiData) => void }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<DraftGroup[]>(() => toDraft(promo));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const panelId = `promo-opciones-${promo.fudo_id}`;

  const save = async () => {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/admin/promos-opciones", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ product_fudo_id: promo.fudo_id, groups: draft.map((g) => ({ ...(g.id !== undefined ? { id: g.id } : {}), name: g.name.trim(), quantity: g.quantity, items: g.items.map((i) => i.fudo_id) })) }),
      });
      const body = (await res.json().catch(() => null)) as (ApiData & { error?: string }) | null;
      if (!res.ok || !body) throw new Error(body?.error ?? "No se pudo guardar.");
      onSaved(body);
      const saved = body.promos.find((p) => p.fudo_id === promo.fudo_id);
      if (saved) setDraft(toDraft(saved));
      setNotice("Guardado. El portal, el bot y los pedidos ya usan estas opciones.");
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No se pudo guardar.");
    } finally {
      setSaving(false);
    }
  };

  const summary =
    promo.groups.length === 0
      ? promo.fudo_groups.length > 0 ? "Usa las opciones de Fudo" : "Sin opciones"
      : promo.groups.map((g) => `${g.quantity} ${g.name}`).join(" · ");

  return (
    <li className="neumorphic rounded-2xl p-4 flex flex-col gap-3">
      <button type="button" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((v) => !v)} className="flex items-center gap-3 text-left min-h-11 lg:min-h-0 w-full min-w-0">
        <span className="flex-1 min-w-0">
          <span className="block text-sm font-black text-gray-800 break-words">{promo.name}</span>
          <span className="block text-xs text-gray-500 break-words">{summary}</span>
        </span>
        {promo.problems.length > 0 && <span className="badge-red inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-2xs font-bold"><AlertTriangle size={12} aria-hidden /> No se puede pedir</span>}
        <ChevronDown size={18} aria-hidden className={open ? "rotate-180" : ""} />
      </button>

      {promo.problems.length > 0 && (
        <ul role="alert" className="text-xs font-bold text-red-600 flex flex-col gap-1">
          {promo.problems.map((p) => <li key={p.groupName}>{p.message}</li>)}
        </ul>
      )}

      {open && (
        <div id={panelId} className="flex flex-col gap-3">
          {promo.fudo_groups.length > 0 && promo.groups.length === 0 && draft.length === 0 && (
            <p className="text-xs text-gray-500">
              Fudo ya le da a esta promo: {promo.fudo_groups.map((g) => g.name).join(", ")}. Si definís grupos para elegir acá, reemplazan a esos.
            </p>
          )}
          {draft.some((g) => !isIncludedGroup(g.items.length)) && promo.fudo_groups.length > 0 && <p className="text-xs text-gray-500">Estos grupos reemplazan a los de Fudo ({promo.fudo_groups.map((g) => g.name).join(", ")}).</p>}
          <PromoOpcionesEditor groups={draft} catalog={catalog} onChange={(next) => { setNotice(null); setDraft(next); }} />
          {error && <p role="alert" className="text-xs font-bold text-red-600 px-3 py-2 rounded-lg bg-red-50 border border-red-100">{error}</p>}
          {notice && <p role="status" className="text-xs font-bold text-green-700 px-3 py-2 rounded-lg bg-green-50 border border-green-100">{notice}</p>}
          <button type="button" onClick={save} disabled={saving} aria-label={`Guardar las opciones de ${promo.name}`} className="self-start btn-glow text-white rounded-full px-5 py-2.5 min-h-11 lg:min-h-0 text-sm font-bold inline-flex items-center gap-2 disabled:opacity-50">
            <Save size={16} aria-hidden /> {saving ? "Guardando..." : "Guardar opciones"}
          </button>
        </div>
      )}
    </li>
  );
}

/** Admin → Promos del día → «Qué elige el cliente»: por promo, grupos «elegir N» con productos que vienen de Fudo. Se guarda aparte del botón general. */
export function PromoOpcionesSection() {
  const [data, setData] = useState<ApiData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [onlyEmpty, setOnlyEmpty] = useState(false);

  const load = useCallback(async (): Promise<ApiData> => {
    const res = await fetch("/api/admin/promos-opciones", { cache: "no-store" });
    if (!res.ok) throw new Error("No se pudieron cargar las opciones de las promos.");
    return (await res.json()) as ApiData;
  }, []);

  useEffect(() => {
    let alive = true;
    load().then((d) => alive && setData(d)).catch((e: unknown) => alive && setError(e instanceof Error ? e.message : "No se pudo cargar."));
    return () => { alive = false; };
  }, [load]);

  const withoutOptions = useMemo(() => (data?.promos ?? []).filter((p) => p.groups.length === 0 && p.fudo_groups.length === 0), [data]);
  const shown = (data?.promos ?? []).filter((p) => !onlyEmpty || withoutOptions.includes(p));

  return (
    <section aria-labelledby="promo-opciones-title" className="neumorphic rounded-2xl p-5 flex flex-col gap-3">
      <div>
        <h2 id="promo-opciones-title" className="font-headline text-xl font-black text-gray-800">Qué elige el cliente</h2>
        <p className="text-sm text-gray-500 mt-1 max-w-2xl">
          Para cada promo, definí qué tiene que elegir el cliente (ej. «Empanadas: elegir 6», «Bebida: elegir 1»). Los productos salen de Fudo, así las
          ventas y el stock se siguen contando bien. Lo elegido va incluido en el precio de la promo. Cada promo se guarda con su propio botón.
        </p>
      </div>
      {error && <p role="alert" className="text-xs font-bold text-red-600 px-3 py-2 rounded-lg bg-red-50 border border-red-100">{error}</p>}
      {!data && !error && <div className="h-24 rounded-2xl shimmer" aria-hidden />}
      {data && data.promos.length === 0 && <p className="neumorphic-inset rounded-2xl p-4 text-sm text-gray-500 text-center">No hay promos de Fudo activas.</p>}
      {data && data.promos.length > 0 && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-xs text-gray-500" aria-live="polite">{withoutOptions.length === 0 ? "Todas las promos tienen opciones." : `${withoutOptions.length} de ${data.promos.length} promos no tienen opciones.`}</p>
            {withoutOptions.length > 0 && (
              <button type="button" aria-pressed={onlyEmpty} onClick={() => setOnlyEmpty((v) => !v)} className="min-h-11 lg:min-h-0 rounded-full px-3.5 py-1.5 text-xs font-bold neumorphic text-gray-600 aria-pressed:bg-brand-olive aria-pressed:text-white">
                Ver solo las que no tienen
              </button>
            )}
          </div>
          <ul className="flex flex-col gap-3">
            {shown.map((p) => <PromoCard key={p.fudo_id} promo={p} catalog={data.catalog} onSaved={setData} />)}
          </ul>
        </>
      )}
    </section>
  );
}
