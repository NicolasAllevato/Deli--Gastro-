export const PORTAL_PREFIXES = ["/admin", "/cliente", "/repartidor"] as const;

/** Portal al que pertenece la ruta, o undefined si es pública (login, registro, inicio, etc.). */
export function portalOf(pathname: string) {
  return PORTAL_PREFIXES.find((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** Home de cada rol: a dónde va quien entra a un portal que no es el suyo. */
export const HOME_BY_ROLE = {
  admin: "/admin/ejecutivo",
  cliente: "/cliente",
  repartidor: "/repartidor",
} as const;
