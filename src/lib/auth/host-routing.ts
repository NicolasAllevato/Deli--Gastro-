/** Direcciones públicas: el personal en opsyndely, los clientes en pedidos (la raíz de la-gambeta.com es del sitio web). */
export const APP_ORIGIN = "https://opsyndely.la-gambeta.com";
export const PEDIDOS_HOST = "pedidos.la-gambeta.com";
export const PEDIDOS_ORIGIN = `https://${PEDIDOS_HOST}`;

const STAFF_PATH = /^\/(admin|repartidor|login)(\/|$)/;

const CLIENT_PATH = /^\/(cliente|ingresar|registro)(\/|$)/;
const APP_HOSTS = new Set([new URL(APP_ORIGIN).hostname, `www.${new URL(APP_ORIGIN).hostname}`]);

export interface HostRedirect {
  url: string;
  status: 301 | 307;
}

/**
 * Reglas por host. En `pedidos.*`: `www` va a la dirección sin www, la raíz al portal, y lo del personal
 * (/admin, /repartidor, /login) a la app. En `opsyndely`/`www.opsyndely`, lo exclusivo del cliente va a pedidos: las
 * cookies son host-only y así las sesiones de cliente y de personal no se pisan. Otros hosts devuelven null.
 */
export function hostRedirect(host: string, pathname: string, search: string): HostRedirect | null {
  const name = host.toLowerCase().replace(/:\d+$/, "");
  if (name === `www.${PEDIDOS_HOST}`) return { url: `${PEDIDOS_ORIGIN}${pathname}${search}`, status: 301 };
  if (APP_HOSTS.has(name)) return isClientOnly(pathname, search) ? { url: `${PEDIDOS_ORIGIN}${pathname}${search}`, status: 307 } : null;
  if (name !== PEDIDOS_HOST) return null;
  if (pathname === "/") return { url: `${PEDIDOS_ORIGIN}/cliente`, status: 307 };
  if (STAFF_PATH.test(pathname)) return { url: `${APP_ORIGIN}${pathname}${search}`, status: 307 };
  return null;
}

function isClientOnly(pathname: string, search: string): boolean {
  if (CLIENT_PATH.test(pathname)) return true;
  return /^\/(recuperar|restablecer)\/?$/.test(pathname) && new URLSearchParams(search).get("para") === "cliente";
}
