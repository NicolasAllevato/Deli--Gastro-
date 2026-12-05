import { isSameOriginRequest } from "../auth/origin-guard.ts";

/** Guardas previas del POST de registro: mismo origen (CSRF) y cuerpo JSON. Devuelve el rechazo o null si pasa. */
export function signupRequestRejection(headers: Headers, method: string): { status: 403 | 415; error: string } | null {
  if (!isSameOriginRequest(headers, method)) return { status: 403, error: "Origen no permitido" };
  if (!(headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
    return { status: 415, error: "Content-Type no soportado" };
  }
  return null;
}
