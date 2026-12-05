"use client";

import { useEffect, useState } from "react";
import { TriangleAlert } from "lucide-react";
import { Switch } from "@/components/ui/Switch";
import { WHATSAPP_PROVIDER_KEY, type WhatsAppProvider } from "@/lib/whatsapp/provider";

interface ProviderState {
  provider: WhatsAppProvider;
  openwaConfigured: boolean;
}

const CONFIRM_TEXT =
  "OpenWA no es oficial y el número puede ser bloqueado. ¿Seguro que querés usarlo? Solo para pruebas, nunca con el número del local.";

/** Selector Meta / OpenWA (clave `whatsapp_proveedor`). Solo el dueño llega a esta pantalla. */
export function ProveedorWhatsApp() {
  const [state, setState] = useState<ProviderState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    fetch("/api/whatsapp/provider", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("provider"))))
      .then((data: ProviderState) => alive && setState(data))
      .catch(() => alive && setError("No se pudo leer el proveedor actual."));
    return () => {
      alive = false;
    };
  }, []);

  async function change(useOpenWA: boolean) {
    if (!state) return;
    if (useOpenWA && !window.confirm(CONFIRM_TEXT)) return;
    const next: WhatsAppProvider = useOpenWA ? "openwa" : "meta";
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/config", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [WHATSAPP_PROVIDER_KEY]: next }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? "patch");
      }
      setState({ ...state, provider: next });
    } catch (e: unknown) {
      setError(e instanceof Error && e.message !== "patch" ? e.message : "No se pudo guardar el proveedor.");
    } finally {
      setBusy(false);
    }
  }

  const isOpenWA = state?.provider === "openwa";
  const configured = state?.openwaConfigured ?? false;
  // Se puede apagar siempre; prender solo si OpenWA está configurado.
  const disabled = busy || !state || (!isOpenWA && !configured);
  const hint = !state
    ? "Cargando…"
    : isOpenWA
      ? "Activo: el bot y las respuestas de Conversaciones salen por OpenWA."
      : configured
        ? "Apagado: se usa Meta, el canal oficial."
        : "Apagado: se usa Meta. OpenWA no está configurado (faltan sus datos en el servidor).";

  return (
    <section className="neumorphic rounded-2xl p-5 space-y-3" aria-label="Proveedor de WhatsApp">
      <h2 className="font-headline font-bold text-sm uppercase tracking-widest text-gray-700">Proveedor de mensajes</h2>
      <Switch checked={isOpenWA} onChange={change} disabled={disabled} label="Usar OpenWA (pruebas)" hint={hint} />
      <div
        role="note"
        className="flex gap-2 text-xs font-medium px-3 py-2 rounded-lg border"
        style={{ background: "var(--app-inset)", borderColor: "var(--app-warn)", color: "var(--app-text)" }}
      >
        <TriangleAlert size={14} className="shrink-0 mt-0.5" style={{ color: "var(--app-warn)" }} aria-hidden />
        <p>
          OpenWA no es oficial de WhatsApp: el número puede ser bloqueado. Usalo solo para pruebas con un número que no sea el del local.
          Con OpenWA el bot responde solo con texto: no manda la carta en PDF ni plantillas y no entiende audios ni fotos.
          Los avisos de pedido, las campañas, el resumen diario y los reclamos siguen saliendo por Meta.
        </p>
      </div>
      {error && <p role="alert" className="text-xs font-bold text-red-600">{error}</p>}
    </section>
  );
}
