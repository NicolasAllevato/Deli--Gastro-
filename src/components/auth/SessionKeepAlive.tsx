"use client";

import { useEffect } from "react";
import { isDemoMode } from "@/lib/demo/mode";

const MIN_INTERVAL_MS = 60 * 60 * 1000;

/** Renueva la cookie de sesión al abrir el panel y al volver a la pestaña; el servidor la extiende como mucho una vez por día. */
export function SessionKeepAlive() {
  useEffect(() => {
    if (isDemoMode()) return;
    let last = 0;
    const renew = () => {
      if (document.visibilityState !== "visible" || Date.now() - last < MIN_INTERVAL_MS) return;
      last = Date.now();
      fetch("/api/auth/get-session", { cache: "no-store", credentials: "same-origin" }).catch(() => {
        // Sin conexión: se reintenta la próxima vez que vuelva a la pestaña.
        last = 0;
      });
    };
    renew();
    document.addEventListener("visibilitychange", renew);
    return () => document.removeEventListener("visibilitychange", renew);
  }, []);
  return null;
}
