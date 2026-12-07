"use client";

import { useId, useMemo, useState } from "react";
import { formatMoney } from "@/lib/orders";
import { controlClass, labelClass } from "./carta-ui";

export interface PickerProduct {
  id: string;
  name: string;
  price: number;
  is_active: boolean;
}

interface Props {
  label: string;
  value: string | null;
  products: readonly PickerProduct[];
  onChange: (id: string | null) => void;
}

const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Selector de producto con precio actual (de Fudo); el buscador chico filtra las opciones del mismo select. */
export function ProductPicker({ label, value, products, onChange }: Props) {
  const id = useId();
  const [query, setQuery] = useState("");
  const current = products.find((p) => p.id === value) ?? null;
  const options = useMemo(() => {
    const q = fold(query.trim());
    if (!q) return products;
    return products.filter((p) => p.id === value || fold(p.name).includes(q));
  }, [products, query, value]);

  return (
    <div className="space-y-1.5 min-w-0">
      <label htmlFor={`${id}-sel`} className={labelClass}>{label}</label>
      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        aria-label={`${label}: filtrar productos`}
        placeholder="Filtrar…"
        className={`${controlClass} !py-1 text-xs`}
      />
      <select
        id={`${id}-sel`}
        value={value ?? ""}
        onChange={(e) => {
          onChange(e.target.value || null);
          setQuery("");
        }}
        className={controlClass}
      >
        <option value="">— Sin vincular —</option>
        {options.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name} · {formatMoney(p.price)}{p.is_active ? "" : " (inactivo)"}
          </option>
        ))}
      </select>
      {current && !current.is_active && <p className="text-[11px] font-bold text-[var(--app-warn)]">Producto inactivo: no se muestra el precio.</p>}
    </div>
  );
}
