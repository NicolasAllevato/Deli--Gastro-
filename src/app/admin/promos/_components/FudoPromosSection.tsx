"use client";

import { useState } from "react";
import Link from "next/link";
import { AlertTriangle, ChevronDown, RotateCcw } from "lucide-react";
import { Switch } from "@/components/ui/Switch";
import { formatMoney } from "@/lib/orders";
import { VisibilityBulkBar, type VisibilityKey } from "../../_components/VisibilityBulkBar";
import { DIAS_SEMANA } from "@/lib/promos";
import { MAX_PROMO_DESCRIPTION, PROMO_SLOTS, PROMO_SLOT_LABELS, heuristicDefaults, toggleSlot, type PromoSchedule, type PromoScheduleEntry } from "@/lib/promos-schedule";

export interface FudoPromo { id: string; name: string; price: number; showInPortal: boolean; showInSite: boolean }

interface Props {
  promos: readonly FudoPromo[];
  schedule: PromoSchedule;
  onChange: (next: PromoSchedule) => void;
  /** Guarda «Mostrar en el portal / sitio web» de uno o varios combos (API de productos). Lanza si falla. */
  onVisibility: (ids: readonly string[], key: VisibilityKey, next: boolean) => Promise<void>;
  /** Ids sin vínculo con el sitio web; vacío para quien no puede ver esa pantalla. */
  unlinkedIds: ReadonlySet<string>;
}

function resumenProgramacion(entry: PromoScheduleEntry): string {
  const dias = entry.dias.length === 0 || entry.dias.length === 7 ? "Todos los días" : entry.dias.map((d) => DIAS_SEMANA[d]).join(" ");
  const horas = entry.franjas?.length
    ? entry.franjas.map((f) => PROMO_SLOT_LABELS[f]).join(" y ")
    : entry.desde || entry.hasta ? `${entry.desde ?? "00:00"} a ${entry.hasta ?? "24:00"}` : "todo el día";
  return `${entry.activa ? "" : "Inactiva · "}${dias} · ${horas}`;
}

const inputClass = "rounded-2xl px-3 py-2 text-sm text-gray-800 bg-white border border-gray-300";

/**
 * Promos que vienen de Fudo (ver `isFudoPromo`): nombre y precio de solo lectura, y su programación. Sin programación
 * guardada rige la heurística por nombre; al tocar cualquier campo se parte de lo que ella sugiere.
 */
export function FudoPromosSection({ promos, schedule, onChange, onVisibility, unlinkedIds }: Props) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [savingIds, setSavingIds] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  const apply = async (ids: readonly string[], key: VisibilityKey, next: boolean) => {
    setError(null);
    setBusy(true);
    setSavingIds(new Set(ids));
    try {
      await onVisibility(ids, key, next);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No se pudo completar la acción.");
    } finally {
      setSavingIds(new Set());
      setBusy(false);
    }
  };
  const toggleSelected = (id: string) =>
    setSelected((prev) => {
      const out = new Set(prev);
      if (!out.delete(id)) out.add(id);
      return out;
    });

  const patch = (promo: FudoPromo, change: Partial<PromoScheduleEntry>) => {
    const base = schedule[promo.id] ?? heuristicDefaults(promo.name);
    onChange({ ...schedule, [promo.id]: { ...base, ...change } });
  };
  const reset = (id: string) => {
    const { [id]: _removed, ...rest } = schedule;
    void _removed;
    onChange(rest);
  };

  return (
    <section aria-labelledby="fudo-promos-title" className="flex flex-col gap-3">
      <div>
        <h2 id="fudo-promos-title" className="font-headline text-xl font-black text-gray-800">Promos de Fudo</h2>
        <p className="text-sm text-gray-500 mt-1 max-w-2xl">
          Nombre, precio y si está activa vienen de Fudo y no se editan acá. Programá cuándo y dónde se muestra cada una:
          sin programación guardada se usa el nombre (días, almuerzo o cena).
        </p>
      </div>

      {error && <p role="alert" className="text-xs font-bold text-red-600 px-3 py-2 rounded-lg bg-red-50 border border-red-100">{error}</p>}

      {promos.length > 0 && (
        <VisibilityBulkBar
          selectedCount={promos.filter((p) => selected.has(p.id)).length}
          totalCount={promos.length}
          busy={busy}
          onSelectAll={() => setSelected(new Set(promos.map((p) => p.id)))}
          onClear={() => setSelected(new Set())}
          onApply={(key, next) => {
            const ids = promos.filter((p) => selected.has(p.id)).map((p) => p.id);
            void apply(ids, key, next).then(() => setSelected(new Set()));
          }}
        />
      )}

      {promos.length === 0 && (
        <p className="neumorphic-inset rounded-2xl p-6 text-sm text-gray-500 text-center">No hay promos activas en Fudo.</p>
      )}

      <ul className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {promos.map((promo) => {
          const saved = schedule[promo.id];
          const entry = saved ?? heuristicDefaults(promo.name);
          return (
            <li key={promo.id} className="neumorphic rounded-2xl p-5 flex flex-col gap-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-headline font-black text-gray-800 leading-tight">{promo.name}</p>
                  <p className="text-sm font-bold text-brand-orange mt-0.5">{formatMoney(promo.price)}</p>
                </div>
                <span className={`${saved ? "badge-blue" : "badge-yellow"} text-2xs font-bold px-2 py-0.5 rounded-full uppercase tracking-wider shrink-0`}>
                  {saved ? "Programación guardada" : "Automático: según el nombre"}
                </span>
              </div>

              <label className="inline-flex items-center gap-2 text-xs font-bold text-gray-600">
                <input type="checkbox" checked={selected.has(promo.id)} onChange={() => toggleSelected(promo.id)} aria-label={`Seleccionar ${promo.name}`} />
                Seleccionar
              </label>

              <p className="text-xs text-gray-500">{resumenProgramacion(entry)}</p>

              {promo.showInSite && unlinkedIds.has(promo.id) && (
                <Link href="/admin/sitio" className="badge-yellow self-start inline-flex items-center gap-1.5 rounded-full px-3 py-1 max-sm:min-h-11 text-xs font-bold underline">
                  <AlertTriangle size={14} aria-hidden /> Falta sumarla al sitio
                </Link>
              )}

              <details className="group">
                <summary className="cursor-pointer list-none inline-flex items-center gap-1.5 text-xs font-bold text-gray-700 rounded-full neumorphic px-3 py-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-orange/60">
                  <ChevronDown size={14} aria-hidden className="transition-transform group-open:rotate-180" /> Programación y visibilidad
                </summary>
                <div className="mt-3 flex flex-col gap-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <Switch checked={entry.activa} onChange={(activa) => patch(promo, { activa })} label="Activa" />

              <Switch
                checked={promo.showInSite}
                onChange={(next) => void apply([promo.id], "show_in_site", next)}
                disabled={busy || savingIds.has(promo.id)}
                label="Mostrar en el sitio web"
                aria-label={`Mostrar en el sitio web: ${promo.name}`}
                hint={promo.showInSite ? undefined : "Oculto en el sitio de la pizzería."}
              />
              <Switch
                checked={promo.showInPortal}
                onChange={(next) => void apply([promo.id], "show_in_portal", next)}
                disabled={busy || savingIds.has(promo.id)}
                label="Mostrar en el portal del cliente"
                aria-label={`Mostrar en el portal del cliente: ${promo.name}`}
                hint={promo.showInPortal ? undefined : "Oculto: el cliente y el agente no lo ven."}
              />
              </div>

              <fieldset>
                <legend className="text-xs font-bold text-gray-600 uppercase tracking-widest">Días</legend>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {DIAS_SEMANA.map((label, day) => (
                    <button
                      key={label}
                      type="button"
                      aria-pressed={entry.dias.includes(day)}
                      onClick={() => patch(promo, { dias: entry.dias.includes(day) ? entry.dias.filter((d) => d !== day) : [...entry.dias, day].sort() })}
                      className="rounded-full px-3 py-1.5 max-sm:min-h-11 text-xs font-bold neumorphic text-gray-600 aria-pressed:bg-brand-olive aria-pressed:text-white"
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <p className="mt-1.5 text-2xs text-gray-500">{entry.dias.length === 0 ? "Sin días marcados: todos los días." : "Solo los días marcados."}</p>
              </fieldset>

              <fieldset>
                <legend className="text-xs font-bold text-gray-600 uppercase tracking-widest">Franja</legend>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {PROMO_SLOTS.map((slot) => (
                    <button
                      key={slot}
                      type="button"
                      aria-pressed={entry.franjas?.includes(slot) ?? false}
                      onClick={() => onChange(toggleSlot(schedule, promo, slot))}
                      className="rounded-full px-3 py-1.5 max-sm:min-h-11 text-xs font-bold neumorphic text-gray-600 aria-pressed:bg-brand-olive aria-pressed:text-white"
                    >
                      {PROMO_SLOT_LABELS[slot]}
                    </button>
                  ))}
                </div>
                <p className="mt-1.5 text-2xs text-gray-500">
                  {entry.franjas?.length ? "Vale en el horario de cada franja, que se carga arriba." : "Sin franja: rige el horario de abajo."}
                </p>
              </fieldset>

              {!entry.franjas?.length && <div className="flex flex-wrap gap-3">
                <label className="text-xs font-bold text-gray-600 uppercase tracking-widest">
                  Desde
                  <input type="time" className={`${inputClass} mt-2 block normal-case tracking-normal font-normal`} value={entry.desde ?? ""} onChange={(e) => patch(promo, { desde: e.target.value || null })} />
                </label>
                <label className="text-xs font-bold text-gray-600 uppercase tracking-widest">
                  Hasta
                  <input type="time" className={`${inputClass} mt-2 block normal-case tracking-normal font-normal`} value={entry.hasta ?? ""} onChange={(e) => patch(promo, { hasta: e.target.value || null })} />
                </label>
                <p className="text-2xs text-gray-500 self-end max-w-[220px]">Hora de Buenos Aires. Vacío = sin límite; «hasta» menor que «desde» cruza la medianoche.</p>
              </div>}

              <fieldset className="flex flex-wrap gap-4">
                <legend className="sr-only">Dónde se muestra</legend>
                <label className="inline-flex items-center gap-2 text-sm text-gray-700">
                  <input type="checkbox" checked={entry.portal} onChange={(e) => patch(promo, { portal: e.target.checked })} />
                  Portal del cliente
                </label>
                <label className="inline-flex items-center gap-2 text-sm text-gray-700">
                  <input type="checkbox" checked={entry.bot} onChange={(e) => patch(promo, { bot: e.target.checked })} />
                  Agente de WhatsApp
                </label>
              </fieldset>

              <label className="text-xs font-bold text-gray-600 uppercase tracking-widest">
                Texto (opcional)
                <textarea
                  className={`${inputClass} w-full mt-2 normal-case tracking-normal font-normal`}
                  rows={2}
                  maxLength={MAX_PROMO_DESCRIPTION}
                  value={entry.descripcion ?? ""}
                  placeholder="Si lo dejás vacío se usa la descripción del producto en Fudo"
                  onChange={(e) => patch(promo, { descripcion: e.target.value })}
                />
              </label>

              <button
                type="button"
                disabled={!saved}
                onClick={() => reset(promo.id)}
                className="self-start neumorphic neumorphic-hover rounded-full px-4 py-2 text-xs font-bold text-gray-700 inline-flex items-center gap-2 disabled:opacity-50"
              >
                <RotateCcw size={14} aria-hidden /> Volver a automático
              </button>
                </div>
              </details>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
