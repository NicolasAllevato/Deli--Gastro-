"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { batchMessage, type BatchResponse } from "./invite-shared";

/** Pausa entre tandas: reparte el envío y deja que el botón «Frenar» llegue antes de la próxima. */
const PAUSE_MS = 2500;

async function call<T>(url: string, method: "POST" | "PATCH", body: unknown): Promise<T> {
  const res = await fetch(url, { method, cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(json.error ?? "No se pudo completar la operación. Revisá tu conexión y probá de nuevo.");
  return json;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Manda la invitación en tandas desde esta pestaña: pide una tanda, espera y repite hasta terminar o frenar.
 * Cerrar la pestaña solo pausa (el servidor no sigue por su cuenta); «Continuar» retoma desde donde quedó.
 */
export function useInviteRunner(onProgress: () => Promise<void>) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cancelled = useRef(false);

  useEffect(() => () => { cancelled.current = true; }, []);

  const start = useCallback(async (id: string, resume: boolean) => {
    cancelled.current = false;
    setActiveId(id);
    setNotice(null);
    setError(null);
    try {
      if (resume) await call(`/api/whatsapp/campaigns/${id}`, "PATCH", { action: "resume" });
      for (;;) {
        const r = await call<BatchResponse>(`/api/whatsapp/campaigns/${id}/batch`, "POST", {});
        await onProgress();
        if (r.state !== "running") { setNotice(batchMessage(r)); break; }
        if (cancelled.current) break;
        await sleep(PAUSE_MS);
        if (cancelled.current) break;
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No se pudo enviar.");
    } finally {
      setActiveId(null);
      await onProgress();
    }
  }, [onProgress]);

  const stop = useCallback(async (id: string) => {
    cancelled.current = true;
    try {
      await call(`/api/whatsapp/campaigns/${id}`, "PATCH", { action: "stop" });
      setNotice("Envío frenado. Tocá «Continuar» cuando quieras seguir.");
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "No se pudo frenar.");
    }
  }, []);

  return { activeId, notice, error, start, stop };
}
