export interface InviteResult {
  total: number;
  sent: number;
  failed: number;
  unconfirmed: number;
  skipped: number;
  pending: number;
  registered: number;
}

export interface InvitePreview {
  eligible: number;
  count: number;
  excluded: Record<"con_cuenta" | "baja" | "sin_permiso" | "telefono" | "ya_invitado" | "duplicado", number>;
  sample: string[];
  /** Nombres de todos los que la reciben (hasta el máximo por campaña), sin teléfonos. */
  names: string[];
  maxRecipients: number;
  campaignsLeftToday: number;
  connected: boolean;
  templateStatus: string | null;
}

export type StopReason = "manual" | "limite" | "cuenta" | "plantilla" | "sin_confirmar";

export interface BatchResponse {
  state: "running" | "stopped" | "done" | "failed";
  processed: number;
  stopReason: StopReason | null;
}

/** Texto para el local cuando el envío se frena o termina. */
export function batchMessage(r: BatchResponse): string | null {
  if (r.state === "done") return "Terminó el envío de las invitaciones.";
  if (r.state === "failed") return "Ninguna invitación pudo enviarse. Revisá el resultado abajo.";
  if (r.state !== "stopped") return null;
  switch (r.stopReason) {
    case "limite": return "WhatsApp frenó los envíos por límite de mensajes. Esperá un rato y tocá «Continuar»: los que faltan quedan para después.";
    case "cuenta": return "Meta rechazó los envíos por un problema de la cuenta o del token. Revisá la conexión de WhatsApp y tocá «Continuar».";
    case "plantilla": return "La plantilla de invitación dejó de estar aprobada por Meta. Revisala en Plantillas antes de seguir.";
    case "sin_confirmar": return "Un envío quedó sin confirmar porque Meta no respondió. No se reenvía solo: revisá el chat de esa persona antes de seguir. Podés tocar «Continuar» con el resto.";
    default: return "Envío frenado. Tocá «Continuar» cuando quieras seguir.";
  }
}
