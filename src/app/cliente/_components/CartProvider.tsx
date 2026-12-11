"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { cartLineKey, optionsExtra, type CartOption } from "@/lib/cart-line";

export interface CartProduct {
  id: string;
  name: string;
  price: number;
  image_url: string;
}

export interface CartLine extends CartProduct {
  /** Producto + opciones: identifica la línea (el `id` solo no alcanza, hay docenas con gustos distintos). */
  key: string;
  qty: number;
  /** Elegidas en el selector; ausentes en productos sin opciones y en carritos guardados antes de existir. */
  options?: CartOption[];
}

interface CartContextValue {
  lines: readonly CartLine[];
  count: number;
  subtotal: number;
  /** Con `options` el precio de la línea suma lo que cuestan; la cantidad de cada opción es por unidad. */
  add: (product: CartProduct, options?: CartOption[]) => void;
  setQty: (lineKey: string, qty: number) => void;
  /** Recompensa de puntos elegida para este pedido (se aplica y cobra al confirmarlo). */
  rewardId: string | null;
  setReward: (rewardId: string | null) => void;
  clear: () => void;
}

const STORAGE_KEY = "deli-gastro-cart";
const REWARD_KEY = "deli-gastro-cart-reward";
const MAX_QTY = 20;

const CartContext = createContext<CartContextValue | null>(null);

function readStored(): CartLine[] {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return (parsed as Array<Omit<CartLine, "key"> & { key?: string }>).map((l) => ({ ...l, key: l.key ?? cartLineKey(l.id, l.options) }));
  } catch {
    return [];
  }
}

function readStoredReward(): string | null {
  try {
    return window.sessionStorage.getItem(REWARD_KEY);
  } catch {
    return null;
  }
}

export function CartProvider({ children }: { children: ReactNode }) {
  const [lines, setLines] = useState<readonly CartLine[]>([]);
  const [rewardId, setRewardId] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);

  // El carrito sólo vive en esta pestaña (sessionStorage): al cerrar, se pierde.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLines(readStored());
    setRewardId(readStoredReward());
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    try {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(lines));
    } catch {
      /* sin storage: el carrito sigue funcionando en memoria */
    }
  }, [lines, hydrated]);

  useEffect(() => {
    if (!hydrated) return;
    try {
      if (rewardId) window.sessionStorage.setItem(REWARD_KEY, rewardId);
      else window.sessionStorage.removeItem(REWARD_KEY);
    } catch {
      /* sin storage: la recompensa sigue en memoria */
    }
  }, [rewardId, hydrated]);

  const add = useCallback((product: CartProduct, options?: CartOption[]) => {
    const key = cartLineKey(product.id, options);
    setLines((prev) => {
      const existing = prev.find((l) => l.key === key);
      if (!existing) {
        const withOptions = options && options.length > 0 ? { options, price: product.price + optionsExtra(options) } : {};
        return [...prev, { ...product, ...withOptions, key, qty: 1 }];
      }
      return prev.map((l) => (l.key === key ? { ...l, qty: Math.min(MAX_QTY, l.qty + 1) } : l));
    });
  }, []);

  const setQty = useCallback((lineKey: string, qty: number) => {
    setLines((prev) =>
      qty <= 0
        ? prev.filter((l) => l.key !== lineKey)
        : prev.map((l) => (l.key === lineKey ? { ...l, qty: Math.min(MAX_QTY, qty) } : l)),
    );
  }, []);

  const setReward = useCallback((id: string | null) => setRewardId(id), []);

  const clear = useCallback(() => {
    setLines([]);
    setRewardId(null);
  }, []);

  const value = useMemo<CartContextValue>(
    () => ({
      lines,
      count: lines.reduce((sum, l) => sum + l.qty, 0),
      subtotal: lines.reduce((sum, l) => sum + l.price * l.qty, 0),
      add,
      setQty,
      rewardId,
      setReward,
      clear,
    }),
    [lines, add, setQty, rewardId, setReward, clear],
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): CartContextValue {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error("useCart debe usarse dentro de <CartProvider>");
  return ctx;
}
