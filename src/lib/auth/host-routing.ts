/** Direcciones públicas: el personal en opsyndely, los clientes en pedidos (la raíz de la-gambeta.com es del sitio web). */
export const APP_ORIGIN = "https://opsyndely.la-gambeta.com";
export const PEDIDOS_HOST = "pedidos.la-gambeta.com";
export const PEDIDOS_ORIGIN = `https://${PEDIDOS_HOST}`;

const STAFF_PATH = /^\/(admin|repartidor|login)(\/|$)/;

export interface HostRedirect {
  url: string;
  status: 301 | 307;
}

/**
 * Reglas por host. Solo actúa en `pedidos.*`: ahí `www` va a la dirección sin www, la raíz al portal, y lo del
 * personal (/admin, /repartidor, /login) a la app. En cualquier otro host devuelve null (todo sigue igual).
 */
export function hostRedirect(host: string, pathname: string, search: string): HostRedirect | null {
  const name = host.toLowerCase().replace(/:\d+$/, "");
  if (name === `www.${PEDIDOS_HOST}`) return { url: `${PEDIDOS_ORIGIN}${pathname}${search}`, status: 301 };
  if (name !== PEDIDOS_HOST) return null;
  if (pathname === "/") return { url: `${PEDIDOS_ORIGIN}/cliente`, status: 307 };
  if (STAFF_PATH.test(pathname)) return { url: `${APP_ORIGIN}${pathname}${search}`, status: 307 };
  return null;
}
