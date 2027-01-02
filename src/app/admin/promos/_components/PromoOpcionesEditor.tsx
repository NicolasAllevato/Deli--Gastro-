"use client";

import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Plus, Search, Trash2, X } from "lucide-react";
import { MAX_GROUPS_PER_PROMO, MAX_GROUP_QUANTITY, MAX_ITEMS_PER_GROUP, MAX_OPTIONS_PER_UNIT, isIncludedGroup, optionsPerUnitMessage } from "@/lib/promo-options";

export interface DraftItem { fudo_id: number; name: string; active: boolean }
export interface DraftGroup { key: string; id?: number; name: string; quantity: number; items: DraftItem[] }
export interface CatalogEntry { fudo_id: number; name: string }

interface Props {
  groups: DraftGroup[];
  catalog: readonly CatalogEntry[];
  onChange: (next: DraftGroup[]) => void;
}

const inputClass = "w-full rounded-2xl px-3 py-2.5 text-sm text-gray-800 bg-white border border-gray-300";
const iconButton = "inline-flex items-center justify-center min-h-11 min-w-11 lg:min-h-0 lg:min-w-0 p-2 rounded-xl text-gray-500 hover:text-gray-800 disabled:opacity-30";
const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

function move<T>(list: readonly T[], index: number, delta: number): T[] {
  const next = [...list];
  const target = index + delta;
  [next[index], next[target]] = [next[target]!, next[index]!];
  return next;
}

function ProductSearch({ catalog, taken, disabled, label, onPick }: { catalog: readonly CatalogEntry[]; taken: ReadonlySet<number>; disabled: boolean; label: string; onPick: (entry: CatalogEntry) => void }) {
  const [query, setQuery] = useState("");
  const matches = useMemo(() => {
    const q = fold(query.trim());
    if (q.length < 2) return [];
    return catalog.filter((c) => !taken.has(c.fudo_id) && fold(c.name).includes(q)).slice(0, 8);
  }, [catalog, query, taken]);
  return (
    <div className="flex flex-col gap-2">
      <label className="text-xs font-bold text-gray-600 uppercase tracking-widest">
        <span className="inline-flex items-center gap-1.5"><Search size={13} aria-hidden /> Buscar producto de Fudo</span>
        <input
          type="search"
          className={`${inputClass} mt-2 normal-case tracking-normal font-normal`}
          value={query}
          disabled={disabled}
          placeholder={disabled ? `Máximo ${MAX_ITEMS_PER_GROUP} productos` : "Escribí al menos 2 letras (ej. muzza, coca, carne)"}
          aria-label={label}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      {query.trim().length >= 2 && (
        <ul aria-label="Resultados de la búsqueda" className="flex flex-col gap-1.5">
          {matches.length === 0 && <li className="text-xs text-gray-500 px-1">No hay productos de Fudo con ese nombre (o ya están en el grupo).</li>}
          {matches.map((c) => (
            <li key={c.fudo_id}>
              <button
                type="button"
                onClick={() => { onPick(c); setQuery(""); }}
                aria-label={`Agregar ${c.name}`}
                className="w-full min-h-11 lg:min-h-0 neumorphic neumorphic-hover rounded-xl px-3 py-2 text-left text-sm font-bold text-gray-700 flex items-center gap-2"
              >
                <Plus size={14} aria-hidden /> <span className="min-w-0 break-words">{c.name}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Grupos «Elegir N de estos productos» de una promo. Los productos salen siempre de Fudo; acá no hay texto libre para ellos. */
export function PromoOpcionesEditor({ groups, catalog, onChange }: Props) {
  const patch = (index: number, change: Partial<DraftGroup>) => onChange(groups.map((g, i) => (i === index ? { ...g, ...change } : g)));

  const total = groups.reduce((sum, g) => sum + (g.quantity || 0), 0);

  return (
    <div className="flex flex-col gap-4">
      <p className={`text-xs font-bold ${total > MAX_OPTIONS_PER_UNIT ? "text-red-600" : "text-gray-500"}`} role={total > MAX_OPTIONS_PER_UNIT ? "alert" : undefined}>
        {total > MAX_OPTIONS_PER_UNIT ? optionsPerUnitMessage(total) : `La promo lleva ${total} de ${MAX_OPTIONS_PER_UNIT} productos como máximo por cada unidad.`}
      </p>
      {groups.map((group, index) => {
        const taken = new Set(group.items.map((i) => i.fudo_id));
        return (
          <fieldset key={group.key} className="neumorphic-inset rounded-2xl p-4 flex flex-col gap-3 min-w-0">
            <legend className="px-1 text-xs font-black uppercase tracking-widest text-gray-500">Grupo {index + 1}</legend>
            <div className="flex flex-wrap items-end gap-3">
              <label className="flex-1 min-w-[10rem] text-xs font-bold text-gray-600 uppercase tracking-widest">
                Nombre
                <input className={`${inputClass} mt-2 normal-case tracking-normal font-normal`} maxLength={40} value={group.name} placeholder="Ej. Bebida" onChange={(e) => patch(index, { name: e.target.value })} />
              </label>
              <label className="w-28 text-xs font-bold text-gray-600 uppercase tracking-widest">
                Elegir
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={MAX_GROUP_QUANTITY}
                  className={`${inputClass} mt-2 tracking-normal font-normal`}
                  value={group.quantity}
                  onChange={(e) => patch(index, { quantity: Math.trunc(Number(e.target.value)) || 0 })}
                />
              </label>
              <div className="flex items-center">
                <button type="button" aria-label={`Subir el grupo ${group.name || index + 1}`} disabled={index === 0} onClick={() => onChange(move(groups, index, -1))} className={iconButton}><ArrowUp size={16} aria-hidden /></button>
                <button type="button" aria-label={`Bajar el grupo ${group.name || index + 1}`} disabled={index === groups.length - 1} onClick={() => onChange(move(groups, index, 1))} className={iconButton}><ArrowDown size={16} aria-hidden /></button>
                <button type="button" aria-label={`Eliminar el grupo ${group.name || index + 1}`} onClick={() => onChange(groups.filter((_, i) => i !== index))} className={`${iconButton} hover:text-red-500`}><Trash2 size={16} aria-hidden /></button>
              </div>
            </div>
            <p className="text-2xs text-gray-500">
              {isIncludedGroup(group.items.length)
                ? `Viene incluido: ${group.quantity || "N"} por cada unidad de la promo, ya marcado. El cliente no lo elige.`
                : `El cliente elige exactamente ${group.quantity || "N"} por cada unidad de la promo, sin recargo.`}
            </p>

            {group.items.length > 0 && (
              <ul aria-label={`Productos de ${group.name || `grupo ${index + 1}`}`} className="flex flex-col gap-1.5">
                {group.items.map((item, itemIndex) => (
                  <li key={item.fudo_id} className="neumorphic rounded-xl px-3 py-1.5 flex items-center gap-1 min-w-0">
                    <span className={`flex-1 min-w-0 text-sm font-bold break-words ${item.active ? "text-gray-800" : "text-red-600"}`}>
                      {item.name}{item.active ? "" : " (inactivo en Fudo)"}
                    </span>
                    <button type="button" aria-label={`Subir ${item.name}`} disabled={itemIndex === 0} onClick={() => patch(index, { items: move(group.items, itemIndex, -1) })} className={iconButton}><ArrowUp size={14} aria-hidden /></button>
                    <button type="button" aria-label={`Bajar ${item.name}`} disabled={itemIndex === group.items.length - 1} onClick={() => patch(index, { items: move(group.items, itemIndex, 1) })} className={iconButton}><ArrowDown size={14} aria-hidden /></button>
                    <button type="button" aria-label={`Quitar ${item.name} de ${group.name || "este grupo"}`} onClick={() => patch(index, { items: group.items.filter((i) => i.fudo_id !== item.fudo_id) })} className={`${iconButton} hover:text-red-500`}><X size={14} aria-hidden /></button>
                  </li>
                ))}
              </ul>
            )}

            <ProductSearch
              catalog={catalog}
              taken={taken}
              disabled={group.items.length >= MAX_ITEMS_PER_GROUP}
              label={`Buscar producto para ${group.name || `el grupo ${index + 1}`}`}
              onPick={(entry) => patch(index, { items: [...group.items, { fudo_id: entry.fudo_id, name: entry.name, active: true }] })}
            />
          </fieldset>
        );
      })}

      <button
        type="button"
        disabled={groups.length >= MAX_GROUPS_PER_PROMO}
        onClick={() => onChange([...groups, { key: crypto.randomUUID(), name: "", quantity: 1, items: [] }])}
        className="self-start min-h-11 lg:min-h-0 neumorphic neumorphic-hover rounded-full px-5 py-2.5 text-sm font-bold text-gray-700 inline-flex items-center gap-2 disabled:opacity-50"
      >
        <Plus size={16} aria-hidden /> Agregar grupo
      </button>
    </div>
  );
}
