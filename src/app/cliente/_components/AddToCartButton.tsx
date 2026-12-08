"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Check, Minus, Plus } from "lucide-react";
import { formatMoney } from "@/lib/orders";
import { useCart, type CartProduct } from "./CartProvider";

interface Props {
  product: CartProduct;
  /** "hero" agrega y va directo al carrito; "card" muestra selector de cantidad; "row" es el "+" redondo de las filas del menú. */
  variant?: "card" | "hero" | "row";
  disabled?: boolean;
}

export function AddToCartButton({ product, variant = "card", disabled = false }: Props) {
  const router = useRouter();
  const { lines, add, setQty } = useCart();
  const [justAdded, setJustAdded] = useState(false);
  const qty = lines.find((l) => l.id === product.id)?.qty ?? 0;

  if (variant === "hero") {
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          add(product);
          router.push("/cliente/carrito");
        }}
        className="gb-btn px-6 py-3 flex items-center gap-2"
      >
        Pedir — {formatMoney(product.price)} <ArrowRight size={15} aria-hidden />
      </button>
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
    add(product);
    setJustAdded(true);
    window.setTimeout(() => setJustAdded(false), 900);
  };
  const Icon = justAdded ? Check : Plus;

  if (variant === "row") {
    return (
      <button type="button" disabled={disabled} onClick={addOne} aria-label={`Agregar ${product.name} al carrito`} className="gb-add">
        <Icon size={20} aria-hidden />
      </button>
    );
  }

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={addOne}
      aria-label={`Agregar ${product.name} al carrito`}
      className="gb-btn px-4 text-xs"
    >
      <Icon size={14} aria-hidden />
      {justAdded ? "Agregado" : "Agregar"}
    </button>
  );
}
