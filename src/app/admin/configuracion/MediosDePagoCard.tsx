"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, Wallet } from "lucide-react";
import { Switch } from "@/components/ui/Switch";

interface Methods {
  efectivo: boolean;
  mercado_pago: boolean;
}

const ENDPOINT = "/api/admin/mercadopago/medios";

async function send(init?: RequestInit): Promise<Methods> {
  const res = await fetch(ENDPOINT, { cache: "no-store", ...init });
  const json = (await res.json().catch(() => ({}))) as Partial<Methods> & { error?: string };
  if (!res.ok) throw new Error(json.error ?? "No se pudo guardar el cambio.");
  return { efectivo: json.efectivo !== false, mercado_pago: json.mercado_pago !== false };
}

/** `mpReady` es null mientras el estado de las credenciales todavía carga. */
export function MediosDePagoCard({ mpReady }: { mpReady: boolean | null }) {
  const [methods, setMethods] = useState<Methods | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    send().then(setMethods).catch((e: unknown) => setError(e instanceof Error ? e.message : "No se pudo cargar. Recargá la página y probá de nuevo."));
  }, []);

  const toggle = async (key: keyof Methods, value: boolean) => {
    if (!methods) return;
    const previous = methods;
    setMethods({ ...methods, [key]: value });
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      setMethods(await send({ method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ [key]: value }) }));
      setSaved(true);
    } catch (e: unknown) {
      setMethods(previous);
      setError(e instanceof Error ? e.message : "No se pudo guardar el cambio.");
    } finally {
      setSaving(false);
    }
  };

  const noneActive = methods !== null && mpReady !== null && !methods.efectivo && !(methods.mercado_pago && mpReady);
  const mpWithoutCredentials = methods?.mercado_pago === true && mpReady === false;

  return (
    <div className="neumorphic-inset rounded-xl p-4 space-y-4">
      <div className="flex items-center gap-3">
        <Wallet size={16} className="text-brand-orange" aria-hidden />
        <p className="text-sm font-bold text-gray-700">Medios de pago</p>
        <span aria-live="polite" className="ml-auto flex items-center gap-1.5 text-xs font-bold text-gray-500">
          {saving && <><Loader2 size={14} className="animate-spin" aria-hidden /> Guardando…</>}
          {!saving && saved && <span className="flex items-center gap-1.5 text-green-700"><CheckCircle2 size={14} aria-hidden /> Guardado</span>}
        </span>
      </div>
      <p className="text-xs text-gray-500">Lo que los clientes pueden elegir al pedir. Apagar uno no afecta los pagos que ya están abiertos.</p>

      <div className="space-y-3">
        <Switch
          id="medio-mercado-pago"
          label="Mercado Pago"
          hint="Pago online con link."
          checked={methods?.mercado_pago ?? false}
          disabled={methods === null || saving}
          onChange={(v) => void toggle("mercado_pago", v)}
        />
        <Switch
          id="medio-efectivo"
          label="Efectivo"
          hint="Se cobra al recibir el pedido."
          checked={methods?.efectivo ?? false}
          disabled={methods === null || saving}
          onChange={(v) => void toggle("efectivo", v)}
        />
      </div>

      {mpWithoutCredentials && (
        <p role="status" className="text-xs text-gray-600">Falta cargar las credenciales: por ahora no se ofrece a los clientes.</p>
      )}
      {noneActive && (
        <p role="alert" className="flex items-start gap-2 text-xs font-bold text-red-600">
          <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden />
          Ningún medio de pago está habilitado: los clientes no van a poder pedir.
        </p>
      )}
      {error && <p role="alert" className="text-xs font-bold text-red-600">{error}</p>}
    </div>
  );
}
