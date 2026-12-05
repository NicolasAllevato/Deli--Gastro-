import type { SessionState } from "./openwa-admin.ts";

export interface PollStep {
  /** Pedir el QR en este tick (solo si la sesión lo está esperando). */
  fetchQr: boolean;
  /** Seguir con el intervalo; falso al conectar. */
  keepPolling: boolean;
  /** Ocultar y limpiar el QR. */
  clearQr: boolean;
}

/** Qué hacer en cada tick del polling según el estado recién consultado. */
export function nextPollStep(status: SessionState): PollStep {
  if (status === "connected") return { fetchQr: false, keepPolling: false, clearQr: true };
  if (status === "qr_ready") return { fetchQr: true, keepPolling: true, clearQr: false };
  return { fetchQr: false, keepPolling: true, clearQr: true };
}

/** Texto que explica cada estado (sin tecnicismos). */
export function statusText(status: SessionState): string {
  switch (status) {
    case "qr_ready": return "Esperando que escanees el QR";
    case "connected": return "Conectado";
    case "disconnected": return "Desconectado: tocá «Iniciar sesión» para pedir un QR nuevo";
    case "initializing": return "Iniciando… en unos segundos aparece el QR";
    case "authenticating": return "Autenticando…";
    case "failed": return "Con falla: el número puede estar bloqueado o la sesión se usa en otra instancia. Revisá OpenWA";
    default: return "Estado desconocido";
  }
}
