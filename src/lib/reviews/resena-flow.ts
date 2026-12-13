export const REVIEW_MAX_FEEDBACK = 1000;

export const REVIEW_ALREADY_CODE = "already_reviewed";

export type ResenaActions = {
  showComment: boolean;
  googleLabel: string | null;
  localLabel: string;
};

/** Mismas opciones para cualquier puntaje: Google no admite invitar solo a los conformes. */
export function resenaActions(rating: number, mapsUrl: string | null): ResenaActions {
  const hasGoogle = Boolean(mapsUrl);
  return {
    showComment: Number.isInteger(rating) && rating >= 1 && rating <= 5,
    googleLabel: hasGoogle ? "Publicar en Google" : null,
    localLabel: hasGoogle ? "Enviar solo al local" : "Enviar reseña",
  };
}

export function clampFeedback(text: string): string {
  return text.slice(0, REVIEW_MAX_FEEDBACK);
}

export type SaveOutcome = "saved" | "already" | "error";

/** 409 con el código de "ya reseñado" cuenta como guardado; cualquier otro fallo permite reintentar. */
export function saveOutcome(status: number, body: unknown): SaveOutcome {
  if (status >= 200 && status < 300) return "saved";
  const code = typeof body === "object" && body !== null ? (body as { code?: unknown }).code : undefined;
  if (status === 409 && code === REVIEW_ALREADY_CODE) return "already";
  return "error";
}
