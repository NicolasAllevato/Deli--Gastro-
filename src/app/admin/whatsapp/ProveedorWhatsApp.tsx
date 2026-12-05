"use client";

import { useEffect, useState } from "react";
import { TriangleAlert } from "lucide-react";
import { Switch } from "@/components/ui/Switch";
import { WHATSAPP_PROVIDER_KEY, parseWhatsAppProvider, type WhatsAppProvider } from "@/lib/whatsapp/provider";

/** Selector Meta / OpenWA (clave `whatsapp_proveedor`). Solo el dueño llega a esta pantalla. */
export function ProveedorWhatsApp() {
  const [provider, setProvider] = useState<WhatsAppProvider | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    fetch("/api/config", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("config"))))
      .then((config: Record<string, unknown>) => alive && setProvider(parseWhatsAppProvider(config[WHATSAPP_PROVIDER_KEY])))
      .catch(() => alive && setError("No se pudo leer el proveedor actual."));
    return () => {
      alive = false;
    };
  }, []);

  async function change(useOpenWA: boolean) {
    const next: WhatsAppProvider = useOpenWA ? "openwa" : "meta";
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/config", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [WHATSAPP_PROVIDER_KEY]: next }),
      });
      if (!res.ok) throw new Error("patch");
      setProvider(next);
    } catch {
      setError("No se pudo guardar el proveedor.");
    } finally {
      setBusy(false);
    }
  }

  const isOpenWA = provider === "openwa";
  return (
    <section className="neumorphic rounded-2xl p-5 space-y-3" aria-label="Proveedor de WhatsApp">
      <h2 className="font-headline font-bold text-sm uppercase tracking-widest text-gray-700">Proveedor de mensajes</h2>
      <Switch
        checked={isOpenWA}
        onChange={change}
        disabled={busy || provider === null}
        label={isOpenWA ? "OpenWA (pruebas)" : "Meta (oficial)"}
        hint="Apagado usa Meta, el canal oficial. Prendido manda y recibe por OpenWA, conectado por QR."
      />
      <div
        role="note"
        className="flex gap-2 text-xs font-medium text-yellow-800 px-3 py-2 rounded-lg bg-yellow-50 border border-yellow-100"
      >
        <TriangleAlert size={14} className="shrink-0 mt-0.5" aria-hidden />
        <p>
          OpenWA no es oficial de WhatsApp: el número puede ser bloqueado. Usalo solo para pruebas con un número que no sea el del local.
          Con OpenWA el bot responde solo con texto: no manda la carta en PDF ni plantillas y no entiende audios ni fotos.
        </p>
      </div>
      {error && <p role="alert" className="text-xs font-bold text-red-600">{error}</p>}
    </section>
  );
}
