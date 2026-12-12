"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, RotateCcw } from "lucide-react";
import { groupProducts } from "@/lib/catalog/category-order";

interface MenuProduct { name: string; category_id: string | null }
interface MenuCategory { id: string; name: string }

interface Props {
  products: readonly MenuProduct[];
  categories: readonly MenuCategory[];
  /** Keys de grupo guardadas; vacío = orden original. */
  value: readonly string[];
  onChange: (next: string[]) => void;
}

const iconButton = "min-w-10 min-h-10 inline-flex items-center justify-center rounded-xl text-gray-500 hover:text-gray-800 disabled:opacity-30";

/** Orden de los grupos del menú del portal (Promos, Pizzas, Bebidas…), tal como los ve el cliente. */
export function OrdenMenuSection({ products, categories, value, onChange }: Props) {
  const [announcement, setAnnouncement] = useState("");
  const focusTarget = useRef<{ key: string; dir: "up" | "down" } | null>(null);
  const listRef = useRef<HTMLOListElement>(null);

  const groups = useMemo(() => {
    const nameById = new Map(categories.map((c) => [c.id, c.name]));
    return groupProducts(products, nameById, value);
  }, [products, categories, value]);

  // Mover un grupo contra un extremo deshabilita su botón: el foco pasa al botón opuesto para no perderlo.
  useEffect(() => {
    const target = focusTarget.current;
    if (!target) return;
    focusTarget.current = null;
    const find = (dir: string) => listRef.current?.querySelector<HTMLButtonElement>(`[data-orden="${target.key}:${dir}"]`);
    const wanted = find(target.dir);
    (wanted && !wanted.disabled ? wanted : find(target.dir === "up" ? "down" : "up"))?.focus();
  }, [groups]);

  const move = (index: number, delta: -1 | 1) => {
    const keys = groups.map((g) => g.key);
    const target = index + delta;
    [keys[index], keys[target]] = [keys[target]!, keys[index]!];
    const moved = groups[index]!;
    onChange(keys);
    setAnnouncement(`${moved.label}, posición ${target + 1} de ${groups.length}`);
    focusTarget.current = { key: moved.key, dir: delta < 0 ? "up" : "down" };
  };

  const reset = () => {
    onChange([]);
    setAnnouncement("Orden original restablecido");
  };

  return (
    <section aria-labelledby="orden-menu-title" className="neumorphic rounded-2xl p-5 flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="orden-menu-title" className="font-headline text-xl font-black text-gray-800">Orden del menú</h2>
          <p className="text-sm text-gray-500 mt-1 max-w-2xl">
            Elegí en qué orden ven los clientes los grupos del menú del portal, en la lista y en las pestañas.
            Los grupos nuevos se acomodan solos según su tipo.
          </p>
        </div>
        <button
          type="button"
          onClick={reset}
          disabled={value.length === 0}
          className="neumorphic neumorphic-hover rounded-full px-4 py-2 text-sm font-bold text-gray-700 inline-flex items-center gap-2 disabled:opacity-50"
        >
          <RotateCcw size={14} aria-hidden /> Volver al orden original
        </button>
      </div>

      {groups.length === 0 ? (
        <p className="neumorphic-inset rounded-xl p-4 text-sm text-gray-500 text-center">
          Todavía no hay productos visibles en el portal para ordenar.
        </p>
      ) : (
        <ol ref={listRef} className="flex flex-col gap-2" aria-label="Grupos del menú">
          {groups.map((group, index) => (
            <li key={group.key} className="neumorphic-inset rounded-xl px-3 py-1 flex items-center gap-2">
              <span className="text-xs font-black text-gray-500 w-5">{index + 1}</span>
              <span className="flex-1 min-w-0 py-1.5">
                <span className="block text-sm font-bold text-gray-800 break-words" data-orden-label>{group.label}</span>
                <span className="block text-xs font-bold text-gray-500">
                  {group.items.length} {group.items.length === 1 ? "producto" : "productos"}
                </span>
              </span>
              <button type="button" data-orden={`${group.key}:up`} aria-label={`Subir ${group.label}`} disabled={index === 0} onClick={() => move(index, -1)} className={iconButton}>
                <ArrowUp size={16} aria-hidden />
              </button>
              <button type="button" data-orden={`${group.key}:down`} aria-label={`Bajar ${group.label}`} disabled={index === groups.length - 1} onClick={() => move(index, 1)} className={iconButton}>
                <ArrowDown size={16} aria-hidden />
              </button>
            </li>
          ))}
        </ol>
      )}
      <p role="status" aria-live="polite" className="sr-only">{announcement}</p>
    </section>
  );
}
