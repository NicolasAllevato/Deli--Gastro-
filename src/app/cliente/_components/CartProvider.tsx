"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { cartLineKey, optionsExtra, type CartLine, type CartOption, type CartProduct } from "@/lib/cart-line";
import { browserStorages, CART_STORAGE_KEY, MAX_QTY, readStoredCart, visibleTo, writeStoredCart } from "@/lib/cart-storage";

export type { CartLine, CartProduct } from "@/lib/cart-line";

interface CartContextValue {
  lines: readonly CartLine[];
  count: number;
  subtotal: number;
  /** false hasta leer el carrito guardado: antes de eso `lines` está vacío aunque haya algo guardado. */
  ready: boolean;
  /** Con `options` el precio de la línea suma lo que cuestan; la cantidad de cada opción es por unidad. */
  add: (product: CartProduct, options?: CartOption[]) => void;
  setQty: (lineKey: string, qty: number) => void;
  /** Actualiza el precio de líneas (lo que cotiza hoy el servidor) sin tocar cantidades ni opciones. */
  updatePrices: (prices: Readonly<Record<string, number>>) => void;
  /** Recompensa de puntos elegida para este pedido (se aplica y cobra al confirmarlo). */
  rewardId: string | null;
  setReward: (rewardId: string | null) => void;
  clear: () => void;
}

interface CartState {
  lines: readonly CartLine[];
  rewardId: string | null;
  ready: boolean;
}

const CartContext = createContext<CartContextValue | null>(null);

/**
 * `ownerId` = cuenta dueña del carrito: `undefined` mientras no se sabe quién es (no se borra nada), `null` sin sesión.
 * El carrito se guarda en el dispositivo (ver `cart-storage.ts`) y, si falta el almacenamiento, sigue funcionando en memoria.
 */
export function CartProvider({ children, ownerId }: { children: ReactNode; ownerId?: string | null }) {
  const [state, setState] = useState<CartState>({ lines: [], rewardId: null, ready: false });
  const stateRef = useRef(state);
  const ownerRef = useRef(ownerId);
  useEffect(() => {
    ownerRef.current = ownerId;
  }, [ownerId]);

  const show = useCallback((next: CartState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  const persist = useCallback((next: CartState) => {
    writeStoredCart(browserStorages().local, { owner: ownerRef.current ?? null, updatedAt: Date.now(), lines: [...next.lines], rewardId: next.rewardId });
  }, []);

  // Escribe en el acto (no en un efecto): al pagar con Mercado Pago la página se va enseguida y un efecto no llegaría a correr.
  const commit = useCallback(
    (change: (prev: CartState) => Pick<CartState, "lines" | "rewardId">) => {
      const next = { ...change(stateRef.current), ready: true };
      show(next);
      persist(next);
    },
    [show, persist],
  );

  const load = useCallback(() => {
    const { local, session } = browserStorages();
    const { cart, adopt } = visibleTo(readStoredCart(local, session, Date.now()), ownerRef.current);
    const next = { lines: cart?.lines ?? [], rewardId: cart?.rewardId ?? null, ready: true };
    show(next);
    // Armado sin sesión: pasa a ser de la cuenta que entró.
    if (adopt) persist(next);
  }, [show, persist]);

  useEffect(() => {
    // Leer el almacenamiento solo se puede en el navegador, después de hidratar.
    load();
  }, [load, ownerId]);

  // Otra pestaña cambió el carrito: se toma lo suyo en vez de pisarlo con una copia vieja al próximo cambio.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === CART_STORAGE_KEY) load();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [load]);

  const add = useCallback(
    (product: CartProduct, options?: CartOption[]) => {
      const key = cartLineKey(product.id, options);
      commit((prev) => {
        const existing = prev.lines.find((l) => l.key === key);
        if (!existing) {
          const withOptions = options && options.length > 0 ? { options, price: product.price + optionsExtra(options) } : {};
          return { ...prev, lines: [...prev.lines, { ...product, ...withOptions, key, qty: 1 }] };
        }
        return { ...prev, lines: prev.lines.map((l) => (l.key === key ? { ...l, qty: Math.min(MAX_QTY, l.qty + 1) } : l)) };
      });
    },
    [commit],
  );

  const setQty = useCallback(
    (lineKey: string, qty: number) =>
      commit((prev) => ({
        ...prev,
        lines: qty <= 0 ? prev.lines.filter((l) => l.key !== lineKey) : prev.lines.map((l) => (l.key === lineKey ? { ...l, qty: Math.min(MAX_QTY, qty) } : l)),
      })),
    [commit],
  );

  const updatePrices = useCallback(
    (prices: Readonly<Record<string, number>>) =>
      commit((prev) => ({ ...prev, lines: prev.lines.map((l) => (prices[l.key] !== undefined && prices[l.key] !== l.price ? { ...l, price: prices[l.key]! } : l)) })),
    [commit],
  );

  const setReward = useCallback((id: string | null) => commit((prev) => ({ ...prev, rewardId: id })), [commit]);
  const clear = useCallback(() => commit(() => ({ lines: [], rewardId: null })), [commit]);

  const value = useMemo<CartContextValue>(
    () => ({
      lines: state.lines,
      count: state.lines.reduce((sum, l) => sum + l.qty, 0),
      subtotal: state.lines.reduce((sum, l) => sum + l.price * l.qty, 0),
      ready: state.ready,
      add,
      setQty,
      updatePrices,
      rewardId: state.rewardId,
      setReward,
      clear,
    }),
    [state, add, setQty, updatePrices, setReward, clear],
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): CartContextValue {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error("useCart debe usarse dentro de <CartProvider>");
  return ctx;
}
