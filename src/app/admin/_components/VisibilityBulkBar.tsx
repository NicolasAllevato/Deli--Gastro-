"use client";

import { Eye, EyeOff } from "lucide-react";

export type VisibilityKey = "show_in_portal" | "show_in_site";

/** Cambia los interruptores de varios productos de una vez (PATCH /api/products con `ids`). Devuelve las filas guardadas. */
export async function patchVisibility<T extends { id: string }>(ids: readonly string[], key: VisibilityKey, next: boolean): Promise<T[]> {
  const res = await fetch("/api/products", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids, [key]: next }),
  });
  const json = (await res.json().catch(() => ({}))) as { error?: string; products?: T[] };
  if (!res.ok) throw new Error(json.error ?? "No se pudo completar la acción.");
  return json.products ?? [];
}

interface Props {
  selectedCount: number;
  totalCount: number;
  busy: boolean;
  onSelectAll: () => void;
  onClear: () => void;
  onApply: (key: VisibilityKey, next: boolean) => void;
  /** Menos alto, para dejarla pegada arriba junto al buscador. */
  compact?: boolean;
}

const ACTIONS: Array<{ key: VisibilityKey; next: boolean; label: string }> = [
  { key: "show_in_site", next: true, label: "Mostrar en el sitio web" },
  { key: "show_in_site", next: false, label: "Ocultar en el sitio web" },
  { key: "show_in_portal", next: true, label: "Mostrar en el portal" },
  { key: "show_in_portal", next: false, label: "Ocultar en el portal" },
];

/** Barra de acciones masivas: «Ocultar/Mostrar seleccionados» en el sitio web y en el portal del cliente. */
export function VisibilityBulkBar({ selectedCount, totalCount, busy, onSelectAll, onClear, onApply, compact = false }: Props) {
  return (
    <div role="group" aria-label="Acciones masivas" className={`neumorphic rounded-2xl px-4 ${compact ? "py-2 sm:basis-full" : "py-3"} flex flex-wrap items-center gap-2 shrink-0`}>
      <span className="text-xs font-bold text-gray-600 mr-2" aria-live="polite">
        {selectedCount} seleccionado{selectedCount === 1 ? "" : "s"}
      </span>
      <button type="button" onClick={onSelectAll} disabled={busy || totalCount === 0} className="text-xs font-bold text-brand-orange underline disabled:opacity-50">
        Seleccionar los {totalCount} de la lista
      </button>
      <button type="button" onClick={onClear} disabled={busy || selectedCount === 0} className="text-xs font-bold text-gray-500 underline disabled:opacity-50">
        Limpiar
      </button>
      <div className={`flex gap-2 ml-auto max-sm:w-full max-sm:overflow-x-auto sm:flex-wrap ${selectedCount === 0 ? "max-sm:hidden" : ""}`}>
        {ACTIONS.map((a) => (
          <button
            key={`${a.key}-${a.next}`}
            type="button"
            disabled={busy || selectedCount === 0}
            onClick={() => onApply(a.key, a.next)}
            className="neumorphic neumorphic-hover rounded-full px-3 py-1.5 text-xs font-bold text-gray-700 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            {a.next ? <Eye size={14} aria-hidden /> : <EyeOff size={14} aria-hidden />} {a.label}
          </button>
        ))}
      </div>
    </div>
  );
}
