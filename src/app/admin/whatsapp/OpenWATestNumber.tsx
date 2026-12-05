"use client";

import { useCallback, useEffect, useState } from "react";
import { Link2, QrCode, RefreshCw, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/Button";

const QR_REFRESH_MS = 15_000;

const STATUS_LABEL: Record<string, string> = {
  qr_ready: "Esperando que escanees el QR",
  connected: "Conectado",
  disconnected: "Desconectado",
  initializing: "Iniciando",
  authenticating: "Autenticando",
  failed: "Con falla",
  desconocido: "Estado desconocido",
};

interface SessionState {
  status: string;
  phone: string | null;
  pushName: string | null;
}

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { cache: "no-store", ...init });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? "No se pudo completar la acción.");
  return body;
}

/** Tarjeta «Número de prueba (OpenWA)»: estado, QR y webhook, todo por el servidor (la API key no llega acá). */
export function OpenWATestNumber() {
  const [session, setSession] = useState<SessionState | null>(null);
  const [showQr, setShowQr] = useState(false);
  const [qr, setQr] = useState<string | null>(null);
  const [qrMissing, setQrMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refreshStatus = useCallback(async () => {
    try {
      setSession(await getJson<SessionState>("/api/whatsapp/openwa/estado"));
      setError(null);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No se pudo consultar el estado.");
    }
  }, []);

  const refreshQr = useCallback(async () => {
    try {
      const data = await getJson<{ status: string; image: string | null }>("/api/whatsapp/openwa/qr");
      setQr(data.image);
      setQrMissing(data.image === null);
      setSession((prev) => (prev ? { ...prev, status: data.status } : prev));
      if (data.status === "connected") {
        setShowQr(false);
        void refreshStatus();
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No se pudo obtener el QR.");
    }
  }, [refreshStatus]);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  // Mientras se muestra el QR y la sesión espera el escaneo, se refresca cada ~15 s; se frena al conectar.
  const waiting = showQr && session?.status !== "connected";
  useEffect(() => {
    if (!waiting) return;
    void refreshQr();
    const timer = setInterval(() => void refreshQr(), QR_REFRESH_MS);
    return () => clearInterval(timer);
  }, [waiting, refreshQr]);

  async function connectWebhook() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await getJson<{ action: string }>("/api/whatsapp/openwa/webhook", { method: "POST" });
      setNotice(res.action === "created" ? "Webhook creado: OpenWA ya le avisa al bot." : "Webhook actualizado: OpenWA ya le avisa al bot.");
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No se pudo conectar el webhook.");
    } finally {
      setBusy(false);
    }
  }

  const label = session ? (STATUS_LABEL[session.status] ?? STATUS_LABEL.desconocido) : "Consultando…";
  return (
    <section className="neumorphic rounded-2xl p-5 space-y-3" aria-label="Número de prueba (OpenWA)">
      <h2 className="font-headline font-bold text-sm uppercase tracking-widest text-gray-700">Número de prueba (OpenWA)</h2>
      <p className="text-xs text-gray-500">
        Estado: <strong>{label}</strong>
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

      {showQr && session?.status !== "connected" && (
        <div className="flex flex-col items-center gap-2">
          {qr ? (
            // eslint-disable-next-line @next/next/no-img-element -- data URL del QR, no hay nada que optimizar
            <img src={qr} alt="Código QR para vincular el número de prueba" className="w-56 h-56 rounded-lg bg-white p-2" />
          ) : (
            <p role="status" className="text-xs text-gray-500">
              {qrMissing ? "OpenWA todavía no generó el QR o lo mandó en un formato que no se puede mostrar." : "Cargando QR…"}
            </p>
          )}
          <p className="text-xs text-gray-500">En WhatsApp: Dispositivos vinculados → Vincular dispositivo. Se actualiza solo.</p>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" leftIcon={<RefreshCw size={14} aria-hidden />} onClick={() => void refreshStatus()} aria-label="Actualizar estado de OpenWA">
          Actualizar estado
        </Button>
        <Button size="sm" leftIcon={<QrCode size={14} aria-hidden />} onClick={() => setShowQr((v) => !v)} aria-label={showQr ? "Ocultar QR" : "Mostrar QR"}>
          {showQr ? "Ocultar QR" : "Mostrar QR"}
        </Button>
        <Button size="sm" variant="secondary" leftIcon={<Link2 size={14} aria-hidden />} onClick={connectWebhook} loading={busy} aria-label="Conectar webhook al bot">
          Conectar webhook al bot
        </Button>
      </div>
      {error && <p role="alert" className="text-xs font-bold text-red-600">{error}</p>}
      {notice && <p role="status" className="text-xs font-bold text-green-700">{notice}</p>}
    </section>
  );
}
