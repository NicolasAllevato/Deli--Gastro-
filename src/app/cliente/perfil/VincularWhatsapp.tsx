"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, ExternalLink, Loader2, MessageCircle, RefreshCw } from "lucide-react";

interface LinkState {
  available: boolean;
  linked: boolean;
  phone: string | null;
}

interface IssuedCode {
  code: string;
  expiresAt: string;
  whatsappUrl: string | null;
}

async function fetchLinkState(): Promise<LinkState | null> {
  const res = await fetch("/api/client/whatsapp-link", { cache: "no-store" }).catch(() => null);
  return res?.ok ? ((await res.json()) as LinkState) : null;
}

/** Une el WhatsApp con la cuenta: así los puntos y el saldo de cada compra, por el portal o por WhatsApp, quedan en un solo lugar. */
export function VincularWhatsapp() {
  const [state, setState] = useState<LinkState | null>(null);
  const [issued, setIssued] = useState<IssuedCode | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const apply = useCallback((json: LinkState) => {
    setState(json);
    if (json.linked) setIssued(null);
  }, []);

  const refresh = useCallback(async () => {
    const json = await fetchLinkState();
    if (json) apply(json);
  }, [apply]);

  useEffect(() => {
    let alive = true;
    const load = () => {
      void fetchLinkState().then((json) => {
        if (alive && json) apply(json);
      });
    };
    load();
    const onVisible = () => {
      if (document.visibilityState === "visible") load();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [apply]);

  const requestCode = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const res = await fetch("/api/client/whatsapp-link", { method: "POST" }).catch(() => null);
    const json = res ? ((await res.json().catch(() => null)) as (IssuedCode & { error?: string }) | null) : null;
    setBusy(false);
    if (!res?.ok || !json?.code) {
      setError(json?.error ?? "No pudimos generar el código. Probá de nuevo.");
      return;
    }
    setIssued({ code: json.code, expiresAt: json.expiresAt, whatsappUrl: json.whatsappUrl });
  };

  if (!state?.available) return null;

  return (
    <section aria-labelledby="vincular-wa-title" className="neumorphic rounded-[2rem] p-5 space-y-3">
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 rounded-full neumorphic-inset flex items-center justify-center shrink-0">
          {state.linked ? <CheckCircle2 size={16} className="text-green-700" aria-hidden /> : <MessageCircle size={16} className="text-gray-500" aria-hidden />}
        </div>
        <div className="min-w-0">
          <h3 id="vincular-wa-title" className="font-headline font-black text-base text-gray-800">Vincular mi WhatsApp</h3>
          {state.linked ? (
            <p className="text-sm text-green-700 font-semibold">Vinculado{state.phone ? ` (${state.phone})` : ""}</p>
          ) : (
            <p className="text-xs text-gray-500 mt-0.5">
              Si también pedís por WhatsApp, unilo con tu cuenta y tus puntos y tu saldo de todas las compras quedan en un solo lugar.
            </p>
          )}
        </div>
      </div>

      {state.linked ? (
        <p className="text-xs text-gray-500">Tus compras por WhatsApp ya suman en esta cuenta. Si cambiás tu teléfono, vas a tener que vincularlo de nuevo.</p>
      ) : issued ? (
        <div className="space-y-3">
          <p className="text-sm text-gray-700">
            Mandá este mensaje al WhatsApp del local desde <strong>tu número</strong>. Después respondé SÍ cuando te pregunte si la cuenta es tuya.
          </p>
          <p className="neumorphic-inset rounded-xl px-4 py-3 font-mono text-sm font-bold text-gray-800 break-all select-all">Vincular mi cuenta: {issued.code}</p>
          <p className="text-xs text-gray-500">El código vence en 15 minutos.</p>
          <div className="flex flex-col min-[380px]:flex-row gap-2">
            {issued.whatsappUrl && (
              <a
                href={issued.whatsappUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex-1 inline-flex items-center justify-center gap-2 min-h-11 px-4 rounded-xl bg-brand-orange text-white text-sm font-bold"
              >
                <ExternalLink size={16} aria-hidden /> Abrir WhatsApp
              </a>
            )}
            <button
              type="button"
              onClick={() => void refresh()}
              className="flex-1 inline-flex items-center justify-center gap-2 min-h-11 px-4 rounded-xl neumorphic-inset text-sm font-bold text-gray-700"
              aria-label="Actualizar el estado de la vinculación"
            >
              <RefreshCw size={16} aria-hidden /> Ya lo mandé
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => void requestCode()}
          disabled={busy}
          className="w-full inline-flex items-center justify-center gap-2 min-h-11 px-4 rounded-xl bg-brand-orange text-white text-sm font-bold disabled:opacity-60"
        >
          {busy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <MessageCircle size={16} aria-hidden />}
          Vincular mi WhatsApp
        </button>
      )}
      {error && (
        <p role="alert" className="text-xs font-bold text-red-600">
          {error}
        </p>
      )}
    </section>
  );
}
