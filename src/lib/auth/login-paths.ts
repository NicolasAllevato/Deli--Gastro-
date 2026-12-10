import { safeRedirect } from "../legal/documents.ts";
import { portalOf } from "./portals.ts";
import { isDemoMode } from "../demo/mode.ts";

export const STAFF_LOGIN = "/login";
export const CLIENT_LOGIN = "/ingresar";
export const STAFF_DEFAULT_REDIRECT = "/admin/ejecutivo";
export const CLIENT_DEFAULT_REDIRECT = "/cliente";

/** Los clientes entran por /ingresar; el personal y el repartidor por /login. En demo todo va a /login, el único con los accesos de ejemplo. */
export function loginPathFor(pathname: string | null | undefined, demo: boolean = isDemoMode()): string {
  return !demo && portalOf(pathname ?? "") === "/cliente" ? CLIENT_LOGIN : STAFF_LOGIN;
}

/** Destino interno válido tras el login del personal; cualquier otra cosa cae en el tablero. */
export function staffRedirectTarget(raw: string | null | undefined): string {
  const value = raw ?? STAFF_DEFAULT_REDIRECT;
  const checked = safeRedirect(value);
  return (checked === "/" && value !== "/") || value.includes("://") ? STAFF_DEFAULT_REDIRECT : checked;
}

/** Destino del formulario de la pestaña Personal: el del repartidor no le sirve a una cuenta del personal. */
export function personalRedirectTarget(redirectTo: string): string {
  return portalOf(redirectTo.split(/[?#]/)[0]) === "/repartidor" ? STAFF_DEFAULT_REDIRECT : redirectTo;
}

/** Destino tras /ingresar: solo rutas del portal cliente; el resto cae en /cliente. */
export function clientRedirectTarget(raw: string | null | undefined): string {
  const checked = safeRedirect(raw);
  if (raw && !raw.includes("://") && portalOf(checked.split(/[?#]/)[0]) === "/cliente") return checked;
  return CLIENT_DEFAULT_REDIRECT;
}

/** Los mails de confirmación viejos apuntan a /login?confirmada=1: solo los clientes se registran solos, así que van a /ingresar. */
export function legacyConfirmedRedirect(pathname: string, search: URLSearchParams): string | null {
  return pathname === STAFF_LOGIN && search.get("confirmada") === "1" ? `${CLIENT_LOGIN}?confirmada=1` : null;
}

/** Destino del link de "restablecer": el cliente vuelve a /ingresar al terminar; el personal (y quien no existe) a /login. */
export function resetRedirectFor(user: object | null | undefined): string {
  const { role, staff_role: staffRole } = (user ?? {}) as { role?: unknown; staff_role?: unknown };
  const isClient = user != null && role !== "admin" && role !== "repartidor" && !staffRole;
  return isClient ? "/restablecer?para=cliente" : "/restablecer";
}
