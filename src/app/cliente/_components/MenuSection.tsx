"use client";

import { useMemo, useState, type CSSProperties } from "react";
import Image from "next/image";
import { FileText, ImageIcon, Search, X } from "lucide-react";
import { formatMoney } from "@/lib/orders";
import { AddToCartButton } from "./AddToCartButton";

export interface MenuCategory {
  id: string;
  name: string;
}

export interface MenuProduct {
  id: string;
  name: string;
  description: string;
  price: number;
  image_url: string;
  category_id: string | null;
}

interface Props {
  categories: readonly MenuCategory[];
  products: readonly MenuProduct[];
  /** Con el local en pausa se puede ver el menú pero no agregar. */
  paused: boolean;
}

/** Normaliza para buscar sin importar mayúsculas ni tildes ("limon" encuentra "Limón"). */
const normalize = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export function MenuSection({ categories, products, paused }: Props) {
  const [active, setActive] = useState<string>("all");
  const [query, setQuery] = useState("");

  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of products) if (p.category_id) map.set(p.category_id, (map.get(p.category_id) ?? 0) + 1);
    return map;
  }, [products]);

  const visible = useMemo(() => {
    const q = normalize(query.trim());
    return products.filter(
      (p) =>
        (active === "all" || p.category_id === active) &&
        (!q || normalize(`${p.name} ${p.description}`).includes(q)),
    );
  }, [products, active, query]);

  const chips: ReadonlyArray<MenuCategory & { count: number }> = [
    { id: "all", name: "Todo", count: products.length },
    ...categories.filter((c) => (counts.get(c.id) ?? 0) > 0).map((c) => ({ ...c, count: counts.get(c.id) ?? 0 })),
  ];

  return (
    <section aria-labelledby="menu-title" className="px-5 fade-up-4">
      <div className="flex items-end justify-between gap-3 mb-4">
        <h3 id="menu-title" className="font-headline text-2xl font-bold uppercase text-gray-800">Menú</h3>
        <div className="flex items-center gap-3">
          <a
            href="/carta.pdf"
            target="_blank"
            rel="noopener"
            className="gb-btn gb-btn--ghost px-3 text-xs"
          >
            <FileText size={14} aria-hidden /> Ver carta (PDF)
          </a>
          <span className="text-xs font-bold text-gray-500">{visible.length} {visible.length === 1 ? "producto" : "productos"}</span>
        </div>
      </div>

      {/* Buscador + categorías: quedan visibles al bajar por el menú */}
      <div className="sticky top-[var(--gb-header-h,66px)] z-30 -mx-5 px-5 pt-2 pb-3 glass-effect border-b-2 border-[var(--gb-line)]">
        <label className="neumorphic-inset rounded-full flex items-center gap-2 px-4 py-2.5">
          <Search size={16} className="text-gray-500 shrink-0" aria-hidden />
          <span className="sr-only">Buscar en el menú</span>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="¿Qué tenés ganas de comer?"
            className="bg-transparent outline-none text-sm text-gray-800 placeholder-gray-500 flex-1 min-w-0"
          />
          {query && (
            <button type="button" onClick={() => setQuery("")} aria-label="Borrar búsqueda" className="min-w-10 min-h-10 inline-flex items-center justify-center text-gray-500 hover:text-gray-800">
              <X size={16} aria-hidden />
            </button>
          )}
        </label>

        <div role="tablist" aria-label="Categorías del menú" className="gb-chips mt-3 -mx-1">
          {chips.map((chip) => (
            <button
              key={chip.id}
              type="button"
              role="tab"
              aria-selected={active === chip.id}
              onClick={() => setActive(chip.id)}
              className="gb-chip"
            >
              {chip.name}
              <span className="gb-chip__count">{chip.count}</span>
            </button>
          ))}
        </div>
      </div>

      {visible.length === 0 ? (
        <div className="neumorphic-inset rounded-2xl p-8 mt-3 text-center text-sm text-gray-500">
          {query ? (
            <>
              No encontramos &ldquo;{query}&rdquo;.{" "}
              <button type="button" className="font-bold underline text-gray-800" onClick={() => { setQuery(""); setActive("all"); }}>
                Ver todo el menú
              </button>
            </>
          ) : (
            "No hay productos disponibles en esta categoría."
          )}
        </div>
      ) : (
        <ul className="gb-card gb-rows mt-4 gb-reveal">
          {visible.map((product, index) => (
            <li key={product.id} className="gb-row" style={{ "--i": Math.min(index, 12) } as CSSProperties}>
              <div className="gb-row__photo">
                {product.image_url ? (
                  <Image src={product.image_url} alt={product.name} fill sizes="88px" className="object-cover" />
                ) : (
                  <ImageIcon size={26} aria-hidden />
                )}
              </div>
              <div className="min-w-0">
                <h4 className="gb-row__name">{product.name}</h4>
                {product.description && <p className="gb-row__desc line-clamp-2">{product.description}</p>}
                <p className="gb-row__price mt-1">{formatMoney(product.price)}</p>
              </div>
              <AddToCartButton
                variant="row"
                product={{ id: product.id, name: product.name, price: product.price, image_url: product.image_url }}
                disabled={paused}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
