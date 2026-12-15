"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, ExternalLink, Loader2, MessageCircle, RefreshCw, Unlink } from "lucide-react";

interface LinkState {
  available: boolean;
  linked: boolean;
  phone: string | null;
  /** El cliente ya respondió VINCULAR en WhatsApp: falta confirmar acá. */
  pending: { phone: string } | null;
}

interface IssuedCode {
  code: string;
  expiresAt: string;
  whatsappUrl: string | null;
}

type Action = "confirm" | "cancel" | "unlink";

const POLL_MS = 5000;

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
  const [notice, setNotice] = useState<string | null>(null);
  const [askUnlink, setAskUnlink] = useState(false);
  const alive = useRef(true);

  const apply = useCallback((json: LinkState) => {
    setState(json);
    if (json.linked) setIssued(null);
  }, []);

  const refresh = useCallback(async () => {
    const json = await fetchLinkState();
    if (alive.current && json) apply(json);
  }, [apply]);

  useEffect(() => {
    alive.current = true;
    void refresh();
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      alive.current = false;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [refresh]);

  // Sondeo suave: solo mientras hay un código vigente (o una confirmación esperando) y la pestaña se ve.
  const waiting = Boolean(issued) || Boolean(state?.pending);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [waiting, refresh]);

  useEffect(() => {
    if (!issued) return;
    const left = new Date(issued.expiresAt).getTime() - Date.now();
    if (!Number.isFinite(left)) return;
    const timer = setTimeout(() => setIssued(null), Math.max(0, left));
    return () => clearTimeout(timer);
  }, [issued]);

  const requestCode = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    const res = await fetch("/api/client/whatsapp-link", { method: "POST" }).catch(() => null);
    const json = res ? ((await res.json().catch(() => null)) as (IssuedCode & { error?: string }) | null) : null;
    setBusy(false);
    if (!res?.ok || !json?.code) {
      setError(json?.error ?? "No pudimos generar el código. Probá de nuevo.");
      return;
    }
    setIssued({ code: json.code, expiresAt: json.expiresAt, whatsappUrl: json.whatsappUrl });
  };

  const run = async (action: Action) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    const res = await fetch("/api/client/whatsapp-link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    }).catch(() => null);
    const json = res ? ((await res.json().catch(() => null)) as { error?: string; skippedOld?: number } | null) : null;
    setBusy(false);
    if (!res?.ok) {
      setError(json?.error ?? "No pudimos completar la acción. Probá de nuevo.");
      await refresh();
      return;
    }
    setAskUnlink(false);
    setIssued(null);
    if (action === "confirm" && json?.skippedOld) {
      setNotice("Vinculado. Los puntos y el saldo viejos de ese número no se pasaron porque hace mucho que no tenía movimientos.");
    }
    await refresh();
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
        <div className="space-y-3">
          <p className="text-xs text-gray-500">Tus compras por WhatsApp ya suman en esta cuenta. Si querés usar otro número, primero desvinculá este.</p>
          {askUnlink ? (
            <div className="space-y-2">
              <p className="text-sm text-gray-700">¿Desvincular este WhatsApp? Los puntos y el saldo que ya se unieron se quedan en tu cuenta.</p>
              <div className="flex flex-col min-[380px]:flex-row gap-2">
                <button
                  type="button"
                  onClick={() => void run("unlink")}
                  disabled={busy}
                  className="flex-1 inline-flex items-center justify-center gap-2 min-h-11 px-4 rounded-xl bg-brand-orange text-white text-sm font-bold disabled:opacity-60"
                >
                  {busy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <Unlink size={16} aria-hidden />}
                  Sí, desvincular
                </button>
                <button
                  type="button"
                  onClick={() => setAskUnlink(false)}
                  className="flex-1 inline-flex items-center justify-center min-h-11 px-4 rounded-xl neumorphic-inset text-sm font-bold text-gray-700"
                >
                  Cancelar
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setAskUnlink(true)}
              className="w-full inline-flex items-center justify-center gap-2 min-h-11 px-4 rounded-xl neumorphic-inset text-sm font-bold text-gray-700"
            >
              <Unlink size={16} aria-hidden /> Desvincular mi WhatsApp
            </button>
          )}
        </div>
      ) : state.pending ? (
        <div className="space-y-3">
          <p className="text-sm text-gray-700">
            Se va a unir el WhatsApp <strong>{state.pending.phone}</strong> a tu cuenta. Los puntos, el saldo y los pedidos de ese número pasan a esta cuenta.
          </p>
          <div className="flex flex-col min-[380px]:flex-row gap-2">
            <button
              type="button"
              onClick={() => void run("confirm")}
              disabled={busy}
              className="flex-1 inline-flex items-center justify-center gap-2 min-h-11 px-4 rounded-xl bg-brand-orange text-white text-sm font-bold disabled:opacity-60"
            >
              {busy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <CheckCircle2 size={16} aria-hidden />}
              Confirmar
            </button>
            <button
              type="button"
              onClick={() => void run("cancel")}
              disabled={busy}
              className="flex-1 inline-flex items-center justify-center min-h-11 px-4 rounded-xl neumorphic-inset text-sm font-bold text-gray-700 disabled:opacity-60"
            >
              Cancelar
            </button>
          </div>
          <p className="text-xs text-gray-500">Si no reconocés este número, cancelá.</p>
        </div>
      ) : issued ? (
        <div className="space-y-3">
          <p className="text-sm text-gray-700">
            Mandá este mensaje al WhatsApp del local desde <strong>tu número</strong>. Después respondé VINCULAR cuando te pregunte si la cuenta es tuya y volvé acá a confirmar.
          </p>
          <p className="neumorphic-inset rounded-xl px-4 py-3 font-mono text-sm font-bold text-gray-800 break-all select-all">Vincular mi cuenta: {issued.code}</p>
          <p className="text-xs font-bold text-gray-700">No compartas este código con nadie. El local nunca te lo pide.</p>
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
          <button
            type="button"
            onClick={() => void requestCode()}
            disabled={busy}
            className="w-full inline-flex items-center justify-center gap-2 min-h-11 px-4 rounded-xl text-sm font-bold text-gray-700 underline disabled:opacity-60"
          >
            Generar otro código
          </button>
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
      {notice && (
        <p role="status" className="text-xs font-bold text-green-700">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs font-bold text-red-600">
          {error}
        </p>
      )}
    </section>
  );
}
