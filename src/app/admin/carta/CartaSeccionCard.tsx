"use client";

import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Plus, Trash2, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Switch } from "@/components/ui/Switch";
import { ProductPicker, type PickerProduct } from "./ProductPicker";
import { blockClass, controlClass, controlErrorClass, labelClass } from "./carta-ui";

export interface ItemDraft {
  id: string;
  nombre: string;
  nota: string | null;
  producto_id: string | null;
  producto_id_2: string | null;
  activo: boolean;
}
export interface SeccionDraft {
  id: string;
  titulo: string;
  columnas: string[];
  estilo: "lista" | "gustos";
  nota: string | null;
  activo: boolean;
  items: ItemDraft[];
}

interface Props {
  seccion: SeccionDraft;
  index: number;
  total: number;
  products: readonly PickerProduct[];
  abierta: boolean;
  onToggle: () => void;
  onChange: (patch: Partial<SeccionDraft>) => void;
  onMove: (to: number) => void;
  onRemove: () => void;
  onAddItem: () => void;
}

const move = <T,>(list: readonly T[], from: number, to: number): T[] => {
  if (to < 0 || to >= list.length) return [...list];
  const copy = [...list];
  const [it] = copy.splice(from, 1);
  copy.splice(to, 0, it);
  return copy;
};

/** Una sección de la carta, plegable: plegada muestra título y líneas visibles; abierta, sus datos y una fila por cada línea. */
export function CartaSeccionCard({ seccion: s, index, total, products, abierta, onToggle, onChange, onMove, onRemove, onAddItem }: Props) {
  const editItem = (ii: number, patch: Partial<ItemDraft>) =>
    onChange({ items: s.items.map((it, i) => (i === ii ? { ...it, ...patch } : it)) });
  const tituloVacio = s.titulo.trim() === "";
  const visibles = s.items.filter((it) => it.activo).length;
  const bodyId = `${s.id}-cuerpo`;

  return (
    <article className={`${blockClass} scroll-mt-40 overflow-hidden ${s.activo ? "" : "opacity-75"}`} aria-label={`Sección ${s.titulo}`}>
      <header className="flex flex-wrap items-center gap-2 px-4 py-2 bg-[var(--app-inset)]">
        <button
          type="button"
          aria-expanded={abierta}
          aria-controls={bodyId}
          onClick={onToggle}
          className="flex min-h-10 w-full min-w-0 items-center gap-2 rounded-lg sm:w-auto sm:flex-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-accent-text)]/40"
        >
          {abierta ? <ChevronDown size={16} aria-hidden className="shrink-0" /> : <ChevronRight size={16} aria-hidden className="shrink-0" />}
          <span className="shrink-0 text-[11px] font-black uppercase tracking-wider text-[var(--app-accent-text)]">Sección {index + 1}</span>
          <span className="flex min-w-0 flex-1 flex-col sm:flex-row sm:items-center sm:gap-2">
            <span className="min-w-0 truncate text-sm font-bold text-gray-800">{s.titulo.trim() || "Sin título"}</span>
            <span className="shrink-0 text-xs text-gray-500">{visibles} {visibles === 1 ? "línea visible" : "líneas visibles"}</span>
          </span>
        </button>
        <div className="flex w-full items-center justify-end gap-2 sm:w-auto">
          <Switch checked={s.activo} onChange={(v) => onChange({ activo: v })} label="Activa" />
          <Button size="sm" variant="icon" aria-label={`Subir sección ${s.titulo}`} disabled={index === 0} onClick={() => onMove(index - 1)}><ArrowUp size={14} aria-hidden /></Button>
          <Button size="sm" variant="icon" aria-label={`Bajar sección ${s.titulo}`} disabled={index === total - 1} onClick={() => onMove(index + 1)}><ArrowDown size={14} aria-hidden /></Button>
          <Button size="sm" variant="icon" aria-label={`Borrar sección ${s.titulo}`} onClick={onRemove}><Trash2 size={14} aria-hidden /></Button>
        </div>
      </header>

      <div id={bodyId} hidden={!abierta} className="border-t border-[var(--app-border)]">
        {abierta && (
          <>
      <div className="p-4 space-y-4">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-[1.2fr_1.2fr_1fr]">
          <div className="space-y-1.5">
            <label htmlFor={`${s.id}-titulo`} className={labelClass}>Título</label>
            <input id={`${s.id}-titulo`} className={tituloVacio ? controlErrorClass : controlClass} value={s.titulo} maxLength={80} aria-invalid={tituloVacio} onChange={(e) => onChange({ titulo: e.target.value })} />
            {tituloVacio && <p className="text-[11px] font-bold text-[var(--app-bad)]">Poné un título para la sección.</p>}
          </div>
          <div className="space-y-1.5">
            <label htmlFor={`${s.id}-cols`} className={labelClass}>Columnas de precio</label>
            <input
              id={`${s.id}-cols`}
              className={controlClass}
              value={s.columnas.join(", ")}
              placeholder="8 porciones, Porción"
              onChange={(e) => onChange({ columnas: e.target.value.split(",").map((c) => c.trim()).filter(Boolean).slice(0, 2) })}
            />
            <p className="text-[11px] text-gray-500">Hasta 2, separadas por coma.</p>
          </div>
          <div className="space-y-1.5 sm:col-span-2 lg:col-span-1">
            <label htmlFor={`${s.id}-estilo`} className={labelClass}>Formato</label>
            <select id={`${s.id}-estilo`} className={controlClass} value={s.estilo} onChange={(e) => onChange({ estilo: e.target.value === "gustos" ? "gustos" : "lista" })}>
              <option value="lista">Lista con precios</option>
              <option value="gustos">Precio único + gustos</option>
            </select>
          </div>
        </div>

        <div className="space-y-1.5">
          <label htmlFor={`${s.id}-nota`} className={labelClass}>Nota de la sección <span className="normal-case font-medium">(opcional)</span></label>
          <input id={`${s.id}-nota`} className={controlClass} placeholder="Ej: Todas las pizzas se hacen a la piedra" value={s.nota ?? ""} maxLength={200} onChange={(e) => onChange({ nota: e.target.value })} />
        </div>
      </div>

      <div className="border-t border-[var(--app-border)]">
        <h3 className="px-4 pt-3 text-[11px] font-black uppercase tracking-wider text-gray-500">Líneas de la sección</h3>
        {s.items.length === 0 && <p className="px-4 py-4 text-xs text-gray-500">Esta sección todavía no tiene líneas.</p>}
        <ul className="divide-y divide-[var(--app-border)]">
          {s.items.map((it, ii) => (
            <li key={it.id} className={`px-4 py-3 space-y-2 ${it.activo ? "" : "opacity-60"}`}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="grid place-items-center size-6 shrink-0 rounded-full border border-[var(--app-border)] text-[11px] font-bold text-gray-600" aria-hidden>{ii + 1}</span>
                <span className="flex-1 min-w-0 truncate text-xs font-bold text-gray-700">{it.nombre || "Línea sin nombre"}</span>
                <Switch checked={it.activo} onChange={(v) => editItem(ii, { activo: v })} aria-label={`Línea ${it.nombre} activa`} />
                <Button size="sm" variant="icon" aria-label={`Subir ${it.nombre}`} disabled={ii === 0} onClick={() => onChange({ items: move(s.items, ii, ii - 1) })}><ArrowUp size={14} aria-hidden /></Button>
                <Button size="sm" variant="icon" aria-label={`Bajar ${it.nombre}`} disabled={ii === s.items.length - 1} onClick={() => onChange({ items: move(s.items, ii, ii + 1) })}><ArrowDown size={14} aria-hidden /></Button>
                <Button size="sm" variant="icon" aria-label={`Borrar ${it.nombre}`} onClick={() => onChange({ items: s.items.filter((_, i) => i !== ii) })}><Trash2 size={14} aria-hidden /></Button>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label htmlFor={`${it.id}-nombre`} className={labelClass}>Nombre en la carta</label>
                  <input id={`${it.id}-nombre`} className={it.nombre.trim() === "" ? controlErrorClass : controlClass} value={it.nombre} maxLength={80} aria-invalid={it.nombre.trim() === ""} onChange={(e) => editItem(ii, { nombre: e.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor={`${it.id}-nota`} className={labelClass}>Nota <span className="normal-case font-medium">(opcional)</span></label>
                  <input id={`${it.id}-nota`} className={controlClass} value={it.nota ?? ""} maxLength={120} onChange={(e) => editItem(ii, { nota: e.target.value })} />
                </div>
              </div>
              <div className={`grid gap-2 ${s.columnas.length >= 2 ? "grid-cols-1 sm:grid-cols-2" : ""}`}>
                <ProductPicker label={s.columnas[0] ?? "Producto (precio)"} value={it.producto_id} products={products} onChange={(v) => editItem(ii, { producto_id: v })} />
                {s.columnas.length >= 2 && (
                  <ProductPicker label={s.columnas[1]} value={it.producto_id_2} products={products} onChange={(v) => editItem(ii, { producto_id_2: v })} />
                )}
              </div>
              {!it.producto_id && (
                <p className="text-[11px] font-bold text-[var(--app-warn)] flex items-center gap-1"><TriangleAlert size={12} aria-hidden /> Sin producto: sale sin precio</p>
              )}
            </li>
          ))}
        </ul>
        <div className="px-4 py-3 border-t border-[var(--app-border)]">
          <Button size="sm" variant="secondary" leftIcon={<Plus size={14} aria-hidden />} onClick={onAddItem}>Agregar línea</Button>
        </div>
      </div>
          </>
        )}
      </div>
    </article>
  );
}
