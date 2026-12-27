"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Check, Minus, Plus } from "lucide-react";
import { formatMoney } from "@/lib/orders";
import type { CartOption } from "@/lib/cart-line";
import type { ProductOptions } from "@/lib/portal-options";
import { useCart, type CartProduct } from "./CartProvider";
import { OptionsPicker } from "./OptionsPicker";

interface Props {
  product: CartProduct;
  /** "hero" agrega y va directo al carrito; "card" muestra selector de cantidad; "row" es el "+" redondo de las filas del menú. */
  variant?: "card" | "hero" | "row";
  disabled?: boolean;
  /** Productos con opciones (docena, promos): agregar abre el selector en vez de sumar directo. */
  options?: ProductOptions;
}

export function AddToCartButton({ product, variant = "card", disabled = false, options }: Props) {
  const router = useRouter();
  const { lines, add, setQty } = useCart();
  const [justAdded, setJustAdded] = useState(false);
  const [picking, setPicking] = useState(false);
  const hasOptions = options !== undefined;
  // Una promo con un grupo de opciones sin productos activos no se puede pedir: se ve, pero no se agrega.
  const unavailable = Boolean(options?.unavailable);
  const off = disabled || unavailable;
  // Con opciones cada combinación es una línea propia: se ajusta desde el carrito, no desde el menú.
  const plain = lines.find((l) => l.key === product.id);
  const qty = hasOptions ? 0 : (plain?.qty ?? 0);

  const picker = picking && options && (
    <OptionsPicker
      productName={product.name}
      options={options}
      onClose={() => setPicking(false)}
      onConfirm={(chosen: CartOption[]) => {
        setPicking(false);
        add(product, chosen);
        if (variant === "hero") router.push("/cliente/carrito");
        else {
          setJustAdded(true);
          window.setTimeout(() => setJustAdded(false), 900);
        }
      }}
    />
  );

  if (variant === "hero") {
    return (
      <>
        <button
          type="button"
          disabled={off}
          onClick={() => {
            if (hasOptions) {
              setPicking(true);
              return;
            }
            add(product);
            router.push("/cliente/carrito");
          }}
          className="gb-btn"
        >
          {unavailable ? "No disponible por ahora" : <>{hasOptions ? "Elegir y pedir" : "Pedir"} — {formatMoney(product.price)}</>} <ArrowRight size={15} aria-hidden />
        </button>
        {picker}
      </>
    );
  }

  if (qty > 0) {
    return (
      <div className={variant === "row" ? "flex flex-col-reverse items-center gap-1" : "flex items-center gap-2"} role="group" aria-label={`Cantidad de ${product.name}`}>
        <button
          type="button"
          onClick={() => setQty(product.id, qty - 1)}
          aria-label={`Quitar una unidad de ${product.name}`}
          className="gb-add gb-add--ghost"
        >
          <Minus size={14} aria-hidden />
        </button>
        <span className="w-6 text-center font-headline text-base font-bold tabular-nums text-gray-800" aria-live="polite">{qty}</span>
        <button
          type="button"
          onClick={() => setQty(product.id, qty + 1)}
          aria-label={`Agregar otra unidad de ${product.name}`}
          className="gb-add"
        >
          <Plus size={14} aria-hidden />
        </button>
      </div>
    );
  }

  const addOne = () => {
    if (hasOptions) {
      setPicking(true);
      return;
    }
    add(product);
    setJustAdded(true);
    window.setTimeout(() => setJustAdded(false), 900);
  };
  const Icon = justAdded ? Check : Plus;

  if (variant === "row") {
    return (
      <>
        <button type="button" disabled={off} onClick={addOne} aria-label={unavailable ? `${product.name}: no disponible por ahora` : `Agregar ${product.name} al carrito`} className="gb-add disabled:opacity-40">
          <Icon size={20} aria-hidden />
        </button>
        {picker}
      </>
    );
  }

  return (
    <>
      <button
        type="button"
        disabled={off}
        onClick={addOne}
        aria-label={unavailable ? `${product.name}: no disponible por ahora` : `Agregar ${product.name} al carrito`}
        className="gb-btn shrink-0"
      >
        <Icon size={14} className="shrink-0" aria-hidden />
        {unavailable ? "No disponible" : justAdded ? "Agregado" : "Agregar"}
      </button>
      {picker}
    </>
  );
}
