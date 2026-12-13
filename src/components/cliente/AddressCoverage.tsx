"use client";

import { Loader2 } from "lucide-react";
import { cn } from "@/lib/cn";
import { useDeliveryQuote } from "./useDeliveryQuote";

/** Si llegamos a esa dirección (cobertura del servidor). Una fuera de zona se puede guardar igual: solo se avisa. */
export function AddressCoverage({ lat, lng }: { lat: number; lng: number }) {
  const { quote, quoting } = useDeliveryQuote({ lat, lng });
  if (quoting) {
    return (
      <p role="status" className="text-xs text-gray-500 flex items-center gap-1.5">
        <Loader2 size={12} className="animate-spin" aria-hidden /> Revisando si llegamos...
      </p>
    );
  }
  if (!quote) return null;
  return (
    <p role="status" className={cn("text-xs font-bold", quote.covered ? "text-green-700" : "text-red-600")}>
      {quote.covered ? "Llegamos a esta dirección." : "Todavía no llegamos a esta dirección."}
    </p>
  );
}
