"use client";

import { useEffect, useMemo, useState } from "react";
import { apiOptions, type CartLine } from "@/lib/cart-line";
import type { CartCheck } from "@/lib/cart-check";

export interface LineIssue {
  kind: "gone" | "options";
  message: string;
}

export interface CartReview {
  /** Líneas válidas que hoy, a esta hora, no se pueden pedir ya (promo fuera de su día u horario): se puede programar. */
  warnings: Readonly<Record<string, string>>;
  /** Líneas que ya no se pueden pedir tal cual (producto que no está, opción que cambió), por clave de línea. */
  issues: Readonly<Record<string, LineIssue>>;
  /** Precios que cambiaron desde que se armó el carrito: ya se actualizaron, se avisa. */
  repriced: readonly string[];
}

const EMPTY: CartReview = { issues: {}, warnings: {}, repriced: [] };

/**
 * Un carrito guardado puede abrirse días después: pregunta al servidor qué sigue valiendo. No bloquea nada si falla
 * (el servidor vuelve a validar todo al confirmar el pedido).
 */
export function useCartReview(lines: readonly CartLine[], ready: boolean, updatePrices: (prices: Readonly<Record<string, number>>) => void): CartReview {
  const [review, setReview] = useState<CartReview>(EMPTY);
  const signature = useMemo(() => lines.map((l) => l.key).join("\n"), [lines]);

  useEffect(() => {
    if (!ready || signature === "") return;
    const controller = new AbortController();
    const snapshot = lines;
    fetch("/api/client/cart-check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: snapshot.map((l) => ({ productId: l.id, qty: l.qty, options: apiOptions(l.options) })) }),
      signal: controller.signal,
    })
      .then((res) => (res.ok ? (res.json() as Promise<{ lines: CartCheck[] }>) : null))
      .then((body) => {
        if (!body || body.lines.length !== snapshot.length) return;
        const issues: Record<string, LineIssue> = {};
        const warnings: Record<string, string> = {};
        const prices: Record<string, number> = {};
        const repriced: string[] = [];
        body.lines.forEach((check, i) => {
          const line = snapshot[i]!;
          if (!check.ok) issues[line.key] = { kind: check.kind, message: check.message };
          else if (check.warning) warnings[line.key] = check.warning;
          if (check.ok && check.price !== line.price) {
            prices[line.key] = check.price;
            repriced.push(line.name);
          }
        });
        setReview({ issues, warnings, repriced });
        if (repriced.length > 0) updatePrices(prices);
      })
      .catch(() => undefined);
    return () => controller.abort();
    // `lines` solo importa cuando cambia el conjunto de líneas (la firma): cambiar cantidades no vuelve a preguntar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, signature, updatePrices]);

  return signature === "" ? EMPTY : review;
}
