"use client";

import { useEffect, useState } from "react";
import { Switch } from "@/components/ui/Switch";

/** Interruptor del mensaje automático «Te extrañamos». Mientras no se pueda leer el estado queda deshabilitado. */
export function WinbackPanel() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    fetch("/api/whatsapp/campaigns/winback", { cache: "no-store" })
      .then(async (res) => {
        const json = (await res.json().catch(() => ({}))) as { enabled?: boolean };
        if (!res.ok || typeof json.enabled !== "boolean") throw new Error("lectura");
        if (alive) setEnabled(json.enabled);
      })
      .catch(() => {
        if (alive) setError("No se pudo leer el estado del mensaje automático.");
      });
    return () => { alive = false; };
  }, []);

  const change = async (next: boolean) => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/whatsapp/campaigns/winback", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: next }),
      });
      const json = (await res.json().catch(() => ({}))) as { enabled?: boolean; error?: string };
      if (!res.ok || typeof json.enabled !== "boolean") throw new Error(json.error ?? "No se pudo guardar el cambio.");
      setEnabled(json.enabled);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No se pudo guardar el cambio.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="neumorphic rounded-2xl p-5 space-y-2" aria-label="Mensaje automático Te extrañamos">
      <Switch
        label="Mensaje automático “Te extrañamos”"
        hint="Se manda una sola vez a quien aceptó promociones y lleva más de 180 días sin pedir."
        checked={enabled === true}
        disabled={enabled === null || saving}
        onChange={(next) => void change(next)}
      />
      {error && <p role="alert" className="text-xs font-bold text-red-600">{error}</p>}
    </section>
  );
}
