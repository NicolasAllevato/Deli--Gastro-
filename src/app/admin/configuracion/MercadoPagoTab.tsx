"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Copy, CreditCard, Plug, Save, Trash2, XCircle } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { MediosDePagoCard } from "./MediosDePagoCard";

type Source = "panel" | "entorno" | null;

interface Status {
  tokenHint: string;
  secretHint: string;
  tokenSource: Source;
  secretSource: Source;
  testMode: boolean;
  baseUrl: string | null;
  ready: boolean;
}

async function request<T>(init?: RequestInit): Promise<T> {
  const res = await fetch("/api/admin/mercadopago", { cache: "no-store", ...init });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(json.error ?? "No se pudo completar la operación. Revisá tu conexión y probá de nuevo.");
  return json;
}

const SOURCE_TEXT = { panel: "guardado en el panel", entorno: "del entorno del servidor" } as const;
const loaded = (hint: string, source: Source) =>
  hint && source ? `Cargado · termina en ${hint} · ${SOURCE_TEXT[source]}` : "Sin cargar";

export function MercadoPagoTab() {
  const [status, setStatus] = useState<Status | null>(null);
  const [accessToken, setAccessToken] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [probe, setProbe] = useState<{ ok: boolean; message: string } | null>(null);

  useEffect(() => {
    request<Status>().then(setStatus).catch((e: unknown) => setError(e instanceof Error ? e.message : "No se pudo cargar. Recargá la página y probá de nuevo."));
  }, []);

  const run = useCallback(async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No se pudo completar la operación. Revisá tu conexión y probá de nuevo.");
    } finally {
      setBusy(false);
    }
  }, []);

  const save = () =>
    run(async () => {
      setStatus(await request<Status>({ method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accessToken, webhookSecret }) }));
      setAccessToken("");
      setWebhookSecret("");
      setProbe(null);
      setNotice("Credenciales guardadas.");
    });

  const test = () =>
    run(async () => {
      setProbe(await request<{ ok: boolean; message: string }>({ method: "POST" }));
    });

  const clear = () => {
    if (!window.confirm("¿Borrar las credenciales guardadas de Mercado Pago?")) return;
    void run(async () => {
      const next = await request<Status>({ method: "DELETE" });
      setStatus(next);
      setProbe(null);
      setNotice(
        next.ready
          ? "Credenciales del panel borradas. El cobro sigue activo con las del entorno del servidor."
          : "Credenciales borradas.",
      );
    });
  };

  const webhookUrl = `${(status?.baseUrl ?? window.location.origin).replace(/\/$/, "")}/api/payments/mercadopago/webhook`;
  const copyUrl = () => run(async () => {
    await navigator.clipboard.writeText(webhookUrl);
    setNotice("URL copiada.");
  });

  return (
    <div className="space-y-5">
      <MediosDePagoCard mpReady={status?.ready ?? null} />

      <div className="flex flex-wrap items-center gap-3">
        <CreditCard size={16} className="text-brand-orange" aria-hidden />
        <p className="text-sm font-bold text-gray-700">Credenciales de Mercado Pago</p>
        {status?.testMode && <span className="badge-yellow text-[11px] font-bold px-2 py-0.5 rounded-full">Modo PRUEBA</span>}
        {status && (
          <span className={`ml-auto flex items-center gap-1.5 text-xs font-bold ${status.ready ? "text-green-700" : "text-gray-500"}`}>
            {status.ready ? <CheckCircle2 size={14} aria-hidden /> : <XCircle size={14} aria-hidden />}
            {status.ready ? "Cobro online activo" : "Cobro online inactivo"}
          </span>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Field
          label="Access Token"
          name="mp_access_token"
          type="password"
          autoComplete="off"
          value={accessToken}
          onChange={(e) => setAccessToken(e.target.value)}
          placeholder="APP_USR-… o TEST-…"
          hint={status ? loaded(status.tokenHint, status.tokenSource) : "Cargando…"}
        />
        <Field
          label="Clave secreta del webhook"
          name="mp_webhook_secret"
          type="password"
          autoComplete="off"
          value={webhookSecret}
          onChange={(e) => setWebhookSecret(e.target.value)}
          hint={status ? loaded(status.secretHint, status.secretSource) : "Cargando…"}
        />
      </div>
      <p className="text-[11px] text-gray-500">Dejá un campo vacío para no cambiarlo. Los valores se guardan cifrados y no se vuelven a mostrar.</p>

      {status && !status.baseUrl && (
        <p className="text-xs text-red-600">Falta la variable PUBLIC_URL del servidor: sin ella el cobro online no se ofrece aunque las credenciales estén cargadas.</p>
      )}

      <div className="neumorphic-inset rounded-xl p-4 space-y-2">
        <p className="text-xs font-bold text-gray-700">URL del webhook (cargala en el panel de Mercado Pago)</p>
        <div className="flex items-center gap-2">
          <code className="flex-1 min-w-0 truncate text-xs text-gray-700">{webhookUrl}</code>
          <Button type="button" variant="icon" size="sm" aria-label="Copiar URL del webhook" disabled={busy} onClick={() => void copyUrl()}>
            <Copy size={14} />
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" leftIcon={<Save size={14} />} disabled={busy || (!accessToken.trim() && !webhookSecret.trim())} onClick={() => void save()}>
          Guardar credenciales
        </Button>
        <Button type="button" size="sm" variant="secondary" leftIcon={<Plug size={14} />} disabled={busy} onClick={() => void test()}>
          Probar conexión
        </Button>
        <Button type="button" size="sm" variant="danger" leftIcon={<Trash2 size={14} />} disabled={busy} onClick={clear}>
          Borrar credenciales
        </Button>
      </div>

      <div aria-live="polite" className="space-y-1">
        {probe && <p className={`text-xs font-bold ${probe.ok ? "text-green-700" : "text-red-600"}`}>{probe.message}</p>}
        {notice && <p className="text-xs font-bold text-green-700">{notice}</p>}
        {error && <p role="alert" className="text-xs font-bold text-red-600">{error}</p>}
      </div>
    </div>
  );
}
