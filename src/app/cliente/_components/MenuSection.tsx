"use client";

import { useMemo, useState, type CSSProperties } from "react";
import Image from "next/image";
import { FileText, ImageIcon, Search, X } from "lucide-react";
import { formatMoney } from "@/lib/orders";
import { Badge } from "@/components/ui/Badge";
import { groupProducts } from "@/lib/catalog/category-order";
import type { ProductOptions } from "@/lib/portal-options";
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
  /** Apto celíacos: se muestra el sello «Sin TACC». */
  sin_tacc?: boolean;
  /** Grupos a elegir al agregar (sabores de la docena, opciones de una promo). */
  options?: ProductOptions;
}

interface Props {
  categories: readonly MenuCategory[];
  products: readonly MenuProduct[];
  /** Con el local en pausa se puede ver el menú pero no agregar. */
  paused: boolean;
  /** Keys de grupo en el orden que eligió el local; vacío = orden natural. */
  groupOrder?: readonly string[];
}

/** Normaliza para buscar sin importar mayúsculas ni tildes ("limon" encuentra "Limón"). */
const normalize = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

export function MenuSection({ categories, products, paused, groupOrder }: Props) {
  const [active, setActive] = useState<string>("all");
  const [query, setQuery] = useState("");

  const nameById = useMemo(() => new Map(categories.map((c) => [c.id, c.name])), [categories]);

  const groups = useMemo(() => {
    const q = normalize(query.trim());
    const matching = q ? products.filter((p) => normalize(`${p.name} ${p.description}`).includes(q)) : products;
    return groupProducts(matching, nameById, groupOrder);
  }, [products, nameById, query, groupOrder]);

  // Los chips salen de todos los grupos (sin buscar), para que no desaparezcan al escribir.
  const chips = useMemo(() => {
    return [{ key: "all", label: "Todo" }, ...groupProducts(products, nameById, groupOrder).map((g) => ({ key: g.key, label: g.label }))];
  }, [products, nameById, groupOrder]);

  const shown = active === "all" ? groups : groups.filter((g) => g.key === active);
  const total = shown.reduce((n, g) => n + g.items.length, 0);

  return (
    <section aria-labelledby="menu-title" className="px-5 fade-up-4">
      <div className="flex items-end justify-between gap-3 mb-4">
        <div className="flex flex-col md:flex-row md:items-end md:gap-3">
          <h3 id="menu-title" className="font-headline text-2xl font-bold uppercase text-gray-800">Menú</h3>
          <span className="text-xs font-bold text-gray-500 md:pb-1">{total} {total === 1 ? "producto" : "productos"}</span>
        </div>
        <div className="flex items-center gap-3">
          <a
            href="/carta"
            target="_blank"
            rel="noopener"
            className="gb-btn gb-btn--ghost"
          >
            <FileText size={14} aria-hidden /> Ver carta
          </a>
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
              key={chip.key}
              type="button"
              role="tab"
              aria-selected={active === chip.key}
              onClick={() => setActive(chip.key)}
              className="gb-chip"
            >
              {chip.label}
            </button>
          ))}
        </div>
      </div>

      {total === 0 ? (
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
        shown.map((group, groupIndex) => (
          <section key={group.key} aria-labelledby={`menu-group-${groupIndex}`} className="mt-6">
            <h4 id={`menu-group-${groupIndex}`} className="font-headline text-lg font-bold uppercase text-[var(--app-accent-text)] mb-2 flex items-baseline gap-2">
              {group.label}
              <span className="text-xs font-bold text-gray-500">{group.items.length}</span>
            </h4>
            <ul className="gb-card gb-rows gb-reveal">
              {group.items.map((product, index) => (
                <li key={product.id} className="gb-row" style={{ "--i": Math.min(index, 12) } as CSSProperties}>
                  <div className="gb-row__photo">
                    {product.image_url ? (
                      <Image src={product.image_url} alt={product.name} fill sizes="88px" className="object-cover" />
                    ) : (
                      <ImageIcon size={26} aria-hidden />
                    )}
                  </div>
                  <div className="min-w-0">
                    <h5 className="gb-row__name">
                      {product.name}
                      {product.sin_tacc && <Badge tone="green" className="ml-2 align-middle !py-0.5">Sin TACC</Badge>}
                    </h5>
                    {product.description && <p className="gb-row__desc line-clamp-2">{product.description}</p>}
                    <p className="gb-row__price mt-1">{formatMoney(product.price)}</p>
                  </div>
                  <AddToCartButton
                    variant="row"
                    product={{ id: product.id, name: product.name, price: product.price, image_url: product.image_url }}
                    options={product.options}
                    disabled={paused}
                  />
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
    </section>
  );
}
