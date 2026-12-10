"use client";

import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { MAX_DESTACADOS, type PortalDestacados } from "@/lib/portal-destacados";

export interface DestacadoOption { id: string; name: string }

interface Props {
  value: PortalDestacados;
  options: readonly DestacadoOption[];
  onChange: (next: PortalDestacados) => void;
}

const inputClass = "w-full rounded-2xl px-4 py-2.5 text-sm text-gray-800 bg-white border border-gray-300";
const iconButton = "p-2 rounded-xl text-gray-500 hover:text-gray-800 disabled:opacity-30";

/** Productos del bloque superior del portal («Especial del chef»), en el orden en que se muestran. */
export function DestacadosSection({ value, options, onChange }: Props) {
  const byId = new Map(options.map((o) => [o.id, o]));
  const available = options.filter((o) => !value.productos.includes(o.id));

  const setProductos = (productos: string[]) => onChange({ ...value, productos });
  const move = (index: number, delta: number) => {
    const next = [...value.productos];
    const target = index + delta;
    [next[index], next[target]] = [next[target]!, next[index]!];
    setProductos(next);
  };

  return (
    <section aria-labelledby="destacados-title" className="neumorphic rounded-2xl p-5 flex flex-col gap-3">
      <div>
        <h2 id="destacados-title" className="font-headline text-xl font-black text-gray-800">Destacados del portal</h2>
        <p className="text-sm text-gray-500 mt-1 max-w-2xl">
          Lo que se ve arriba de todo en el portal del cliente. Con uno se muestra grande; con varios, como carrusel.
          Sin ninguno se destaca el producto más caro.
        </p>
      </div>

      <label className="text-xs font-bold text-gray-600 uppercase tracking-widest">
        Etiqueta
        <input className={`${inputClass} mt-2 normal-case tracking-normal font-normal`} maxLength={30} value={value.etiqueta} onChange={(e) => onChange({ ...value, etiqueta: e.target.value })} />
      </label>

      {value.productos.length > 0 && (
        <ol className="flex flex-col gap-2" aria-label="Productos destacados">
          {value.productos.map((id, index) => {
            const name = byId.get(id)?.name ?? "Producto no disponible";
            return (
              <li key={id} className="neumorphic-inset rounded-xl px-3 py-2 flex items-center gap-2">
                <span className="text-xs font-black text-gray-500 w-5">{index + 1}</span>
                <span className="flex-1 text-sm font-bold text-gray-800 truncate">{name}</span>
                <button type="button" aria-label={`Subir ${name}`} disabled={index === 0} onClick={() => move(index, -1)} className={iconButton}>
                  <ArrowUp size={16} aria-hidden />
                </button>
                <button type="button" aria-label={`Bajar ${name}`} disabled={index === value.productos.length - 1} onClick={() => move(index, 1)} className={iconButton}>
                  <ArrowDown size={16} aria-hidden />
                </button>
                <button type="button" aria-label={`Quitar ${name}`} onClick={() => setProductos(value.productos.filter((p) => p !== id))} className={`${iconButton} hover:text-red-500`}>
                  <X size={16} aria-hidden />
                </button>
              </li>
            );
          })}
        </ol>
      )}

      <label className="text-xs font-bold text-gray-600 uppercase tracking-widest">
        <span className="inline-flex items-center gap-1.5"><Plus size={13} aria-hidden /> Agregar producto</span>
        <select
          className={`${inputClass} mt-2 normal-case tracking-normal`}
          value=""
          disabled={value.productos.length >= MAX_DESTACADOS || available.length === 0}
          onChange={(e) => e.target.value && setProductos([...value.productos, e.target.value])}
        >
          <option value="">{value.productos.length >= MAX_DESTACADOS ? `Máximo ${MAX_DESTACADOS} productos` : "Elegí un producto"}</option>
          {available.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
      </label>
    </section>
  );
}
