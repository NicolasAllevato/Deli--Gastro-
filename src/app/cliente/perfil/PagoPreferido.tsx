"use client";

import { useState } from "react";
import { Banknote, Check, CreditCard, Loader2 } from "lucide-react";
import { cn } from "@/lib/cn";
import type { PreferredPayment } from "@/lib/client-addresses-schema";

const OPTIONS: ReadonlyArray<{ value: PreferredPayment | null; label: string }> = [
  { value: "Mercado Pago", label: "Mercado Pago" },
  { value: "Efectivo", label: "Efectivo" },
  { value: null, label: "Sin preferencia" },
];

/** Forma de pago que el carrito trae elegida. No guarda datos de tarjetas. */
export function PagoPreferido({ initial }: { initial: PreferredPayment | null }) {
  const [value, setValue] = useState<PreferredPayment | null>(initial);
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");

  const choose = async (next: PreferredPayment | null) => {
    if (state === "saving" || next === value) return;
    const previous = value;
    setValue(next);
    setState("saving");
    const res = await fetch("/api/client/profile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ preferredPayment: next }),
    }).catch(() => null);
    if (res?.ok) {
      setState("saved");
    } else {
      setValue(previous);
      setState("error");
    }
  };

  return (
    <section aria-labelledby="pago-preferido-title" className="neumorphic rounded-[2rem] p-5 space-y-3">
      <div>
        <h3 id="pago-preferido-title" className="font-headline font-black text-base text-gray-800">Mi forma de pago preferida</h3>
        <p className="text-xs text-gray-500 mt-0.5">El carrito te la trae elegida (si el local la ofrece en ese momento). Siempre podés cambiarla al pedir.</p>
      </div>
      <div role="radiogroup" aria-labelledby="pago-preferido-title" className="grid grid-cols-1 min-[380px]:grid-cols-3 gap-2">
        {OPTIONS.map((o) => (
          <button
            key={o.label}
            type="button"
            role="radio"
            aria-checked={value === o.value}
            onClick={() => void choose(o.value)}
            className={cn(
              "flex items-center justify-center gap-1.5 text-center px-2 py-3 min-h-11 rounded-xl text-xs font-bold transition-all",
              value === o.value ? "bg-brand-orange text-white" : "neumorphic-inset text-gray-600",
            )}
          >
            {o.value === "Mercado Pago" ? <CreditCard size={16} aria-hidden /> : o.value === "Efectivo" ? <Banknote size={16} aria-hidden /> : null}
            {o.label}
          </button>
        ))}
      </div>
      <p className="text-xs text-gray-500">Las tarjetas se cargan y guardan en Mercado Pago, no en esta app.</p>
      <p role="status" className="text-xs font-bold min-h-4">
        {state === "saving" && <span className="text-gray-500 inline-flex items-center gap-1.5"><Loader2 size={12} className="animate-spin" aria-hidden /> Guardando...</span>}
        {state === "saved" && <span className="text-green-700 inline-flex items-center gap-1.5"><Check size={12} aria-hidden /> Guardado</span>}
        {state === "error" && <span role="alert" className="text-red-600">No pudimos guardar tu preferencia. Probá de nuevo.</span>}
      </p>
    </section>
  );
}
