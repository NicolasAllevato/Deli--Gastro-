export const PORTAL_PREFIXES = ["/admin", "/cliente", "/repartidor"] as const;

/** Portal al que pertenece la ruta, o undefined si es pública (login, registro, inicio, etc.). */
export function portalOf(pathname: string) {
  return PORTAL_PREFIXES.find((p) => pathname === p || pathname.startsWith(`${p}/`));
}

