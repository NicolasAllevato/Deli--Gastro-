import type { UserRole } from "./roles.ts";
import { portalOf } from "./portals.ts";
import { CLIENT_LOGIN, STAFF_LOGIN, loginPathFor } from "./login-paths.ts";

const pathOnly = (destination: string) => destination.split(/[?#]/)[0];

/** Cada portal es de un solo rol (/admin, /cliente, /repartidor); las rutas públicas no piden ninguno. */
export function roleServesDestination(role: UserRole, destination: string): boolean {
  const portal = portalOf(pathOnly(destination));
  return portal === undefined || portal === `/${role}`;
}

/** Login al que va quien abre un portal con la sesión de otro rol; null si su rol sirve para esa ruta. */
export function portalDenialLogin(role: UserRole, pathname: string, demo: boolean): string | null {
  if (roleServesDestination(role, pathname)) return null;
  return demo ? STAFF_LOGIN : loginPathFor(pathname, false);
}

const ROLE_LABEL: Record<UserRole, string> = { cliente: "cliente", admin: "personal", repartidor: "repartidor" };

/** El rol que pide el destino, para los avisos («Para entrar como personal…»). */
function destinationLabel(destination: string): string {
  const portal = portalOf(pathOnly(destination));
  return portal === "/cliente" ? "cliente" : portal === "/repartidor" ? "repartidor" : "personal";
}

export interface AccountNotice {
  message: string;
  /** Salida correcta para esa cuenta, si hay una pantalla distinta a la actual. */
  link?: { href: string; label: string };
}

/** Error tras ingresar con una cuenta cuyo rol no sirve para el destino del formulario; null si sirve. */
export function wrongAccountError(role: UserRole, destination: string): AccountNotice | null {
  if (roleServesDestination(role, destination)) return null;
  const target = destinationLabel(destination);
  if (role === "cliente") {
    return { message: "Esta cuenta es de cliente. Para hacer pedidos entrá por “Hacer pedido”.", link: { href: CLIENT_LOGIN, label: "Ir a Hacer pedido" } };
  }
  if (target === "cliente") {
    return { message: "Esta cuenta es del personal. Entrá por “Personal / Admin”.", link: { href: STAFF_LOGIN, label: "Ir a Personal / Admin" } };
  }
  if (role === "repartidor") {
    return { message: "Esta cuenta es de repartidor. Ingresá con la pestaña “Repartidor” y tu PIN, o con una cuenta del personal." };
  }
  return { message: "Esta cuenta es del personal. Para el reparto ingresá con la pestaña “Repartidor” y tu PIN." };
}

/** Aviso de sesión ya abierta cuyo rol no sirve para el destino; null si sirve. */
export function openSessionNotice(role: UserRole, who: string, destination: string): string | null {
  if (roleServesDestination(role, destination)) return null;
  return `Tenés abierta la sesión de ${who} (${ROLE_LABEL[role]}). Para entrar como ${destinationLabel(destination)}, cerrá esa sesión o ingresá con otra cuenta.`;
}
