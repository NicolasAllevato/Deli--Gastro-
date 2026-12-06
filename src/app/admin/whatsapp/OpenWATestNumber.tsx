"use client";

import { useCallback, useEffect, useState } from "react";
import { Link2, Play, QrCode, RefreshCw, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { nextPollStep, statusText } from "@/lib/whatsapp/openwa-polling";
import type { SessionState } from "@/lib/whatsapp/openwa-admin";

const QR_REFRESH_MS = 15_000;
const OWNER_ONLY_TEXT = "Solo el dueño puede conectar el número de prueba";

interface SessionInfo {
  status: SessionState;
  phone: string | null;
  pushName: string | null;
}

class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new ApiError(res.status, body.error ?? "No se pudo completar la acción.");
  return body;
}

/** Tarjeta «Número de prueba (OpenWA)»: estado, QR y webhook, todo por el servidor (la API key no llega acá). */
export function OpenWATestNumber() {
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [showQr, setShowQr] = useState(false);
  const [qr, setQr] = useState<string | null>(null);
  const [qrMissing, setQrMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const fail = useCallback((e: unknown) => {
    if (e instanceof DOMException && e.name === "AbortError") return;
    if (e instanceof ApiError && e.status === 403) {
      setForbidden(true);
      return;
    }
    setError(e instanceof Error ? e.message : "No se pudo completar la acción.");
  }, []);

  const loadStatus = useCallback(async (signal?: AbortSignal) => {
    const info = await getJson<SessionInfo>("/api/whatsapp/openwa/estado", { signal });
    setSession(info);
    setError(null);
    return info;
  }, []);

  useEffect(() => {
    const ac = new AbortController();
    // Fuera del cuerpo síncrono del efecto: el estado se actualiza cuando llega la respuesta.
    const t = setTimeout(() => {
      loadStatus(ac.signal).catch(fail);
    }, 0);
    return () => {
      clearTimeout(t);
      ac.abort();
    };
  }, [loadStatus, fail]);

  // Mientras el QR está visible: cada tick consulta primero el estado y pide /qr solo si la sesión lo espera.
  useEffect(() => {
    if (!showQr) return;
    let ac = new AbortController();

    async function tick() {
      ac.abort();
      ac = new AbortController();
      const { signal } = ac;
      try {
        const info = await loadStatus(signal);
        const step = nextPollStep(info.status);
        if (step.clearQr) {
          setQr(null);
          setQrMissing(false);
        }
        if (step.fetchQr) {
          const data = await getJson<{ image: string | null }>("/api/whatsapp/openwa/qr", { signal });
          setQr(data.image);
          setQrMissing(data.image === null);
          setError(null);
        }
        if (!step.keepPolling) {
          clearInterval(timer);
          setShowQr(false);
        }
      } catch (e: unknown) {
        fail(e);
      }
    }

    const timer = setInterval(() => void tick(), QR_REFRESH_MS);
    void tick();
    return () => {
      clearInterval(timer);
      ac.abort();
    };
  }, [showQr, loadStatus, fail]);

  function toggleQr() {
    if (showQr) {
      setQr(null);
      setQrMissing(false);
    }
    setShowQr((v) => !v);
  }

  async function act(path: string, done: (res: Record<string, unknown>) => void) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      done(await getJson<Record<string, unknown>>(path, { method: "POST" }));
    } catch (e: unknown) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }

  const connectWebhook = () =>
    act("/api/whatsapp/openwa/webhook", (res) => {
      const tested = res.tested as { ok: boolean; botStatus: number | null } | undefined;
      if (tested?.botStatus === 403) setNotice("Conectado. El bot lo va a aceptar cuando actives “Usar OpenWA (pruebas)”.");
      else if (tested?.ok) setNotice("Webhook conectado y probado: OpenWA ya le avisa al bot.");
      else setNotice("Webhook conectado, pero la prueba no dio OK: revisá OpenWA.");
    });
  const startSession = () =>
    act("/api/whatsapp/openwa/iniciar", () => {
      setNotice("Sesión iniciándose: en unos segundos aparece el QR.");
      setShowQr(true);
    });

  if (forbidden) {
    return (
      <section className="neumorphic rounded-2xl p-5" aria-label="Número de prueba (OpenWA)">
        <p role="status" className="text-xs text-gray-500">{OWNER_ONLY_TEXT}</p>
      </section>
    );
  }

  const status = session?.status;
  return (
    <section className="neumorphic rounded-2xl p-5 space-y-3" aria-label="Número de prueba (OpenWA)">
      <h2 className="font-headline font-bold text-sm uppercase tracking-widest text-gray-700">Número de prueba (OpenWA)</h2>
      <p className="text-xs text-gray-500">
        Estado: <strong>{status ? statusText(status) : "Consultando…"}</strong>
        {session?.phone ? ` · número ${session.phone}` : ""}
        {session?.pushName ? ` · ${session.pushName}` : ""}
      </p>
      <div
        role="note"
        className="flex gap-2 text-xs font-medium px-3 py-2 rounded-lg border"
        style={{ background: "var(--app-inset)", borderColor: "var(--app-warn)", color: "var(--app-text)" }}
      >
        <TriangleAlert size={14} className="shrink-0 mt-0.5" style={{ color: "var(--app-warn)" }} aria-hidden />
        <p>Escaneá el QR con un número que NO sea el del local: OpenWA no es oficial y el número puede ser bloqueado.</p>
      </div>

      {showQr && status !== "connected" && (
        <div className="flex flex-col items-center gap-2">
          {qr ? (
            <div className="rounded-lg p-2" style={{ background: "#fff" }}>
              {/* eslint-disable-next-line @next/next/no-img-element -- data URL del QR, no hay nada que optimizar */}
              <img src={qr} alt="Código QR para vincular el número de prueba" className="w-56 h-56" />
            </div>
          ) : (
            <p role="status" className="text-xs text-gray-500">
              {qrMissing ? "OpenWA mandó el QR en un formato que no se puede mostrar." : "Esperando el QR…"}
            </p>
          )}
          <p className="text-xs text-gray-500">En WhatsApp: Dispositivos vinculados → Vincular dispositivo. Se actualiza solo.</p>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" leftIcon={<RefreshCw size={14} aria-hidden />} onClick={() => void loadStatus().catch(fail)} aria-label="Actualizar estado de OpenWA">
          Actualizar estado
        </Button>
        {status === "disconnected" && (
          <Button size="sm" leftIcon={<Play size={14} aria-hidden />} onClick={startSession} loading={busy} aria-label="Iniciar sesión de OpenWA">
            Iniciar sesión
          </Button>
        )}
        {status !== "connected" && status !== "failed" && (
          <Button size="sm" leftIcon={<QrCode size={14} aria-hidden />} onClick={toggleQr} aria-label={showQr ? "Ocultar QR" : "Mostrar QR"}>
            {showQr ? "Ocultar QR" : "Mostrar QR"}
          </Button>
        )}
        <Button size="sm" variant="secondary" leftIcon={<Link2 size={14} aria-hidden />} onClick={connectWebhook} loading={busy} aria-label="Conectar webhook al bot">
          Conectar webhook al bot
        </Button>
      </div>
      {error && <p role="alert" className="text-xs font-bold text-red-600">{error}</p>}
      {notice && <p role="status" className="text-xs font-bold text-green-700">{notice}</p>}
    </section>
  );
}
