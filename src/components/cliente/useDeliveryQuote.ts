"use client";

import { useEffect, useState } from "react";
import type { DeliveryQuote } from "@/lib/zones";

export interface QuotePoint {
  lat: number;
  lng: number;
}

interface Settled {
  key: string;
  quote: DeliveryQuote | null;
}

/**
 * Cobertura y envío del servidor para un punto. Una respuesta que llega después de cambiar de punto se descarta: solo vale la del
 * punto actual (`quoting` es verdadero hasta que llega esa).
 */
export function useDeliveryQuote(point: QuotePoint | null): { quote: DeliveryQuote | null; quoting: boolean } {
  const [settled, setSettled] = useState<Settled | null>(null);
  const key = point ? `${point.lat},${point.lng}` : null;

  useEffect(() => {
    if (!key) return;
    const [lat, lng] = key.split(",").map(Number);
    let cancelled = false;
    fetch("/api/client/quote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lat, lng }),
    })
      .then((res) => (res.ok ? (res.json() as Promise<DeliveryQuote>) : null))
      .catch(() => null)
      .then((quote) => { if (!cancelled) setSettled({ key, quote }); });
    return () => { cancelled = true; };
  }, [key]);

  const current = key !== null && settled?.key === key;
  return { quote: current ? settled.quote : null, quoting: key !== null && !current };
}
