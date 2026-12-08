/**
 * Los links de los mails de cuenta salen de la dirección de la app (opsyndely). Los de un cliente tienen que
 * abrirse en su portal: se reescribe el origen del link y el de su `callbackURL`. Sin `pedidosURL` no cambia nada.
 */
export function clientMailUrl(url: string, pedidosURL: string | undefined): string {
  const target = pedidosURL?.trim().replace(/\/+$/, "");
  if (!target) return url;
  try {
    const link = new URL(url);
    const callback = link.searchParams.get("callbackURL");
    if (!callback || !isClientCallback(callback)) return url;
    const path = new URL(callback, "http://x");
    link.searchParams.set("callbackURL", `${target}${path.pathname}${path.search}`);
    return `${target}${link.pathname}${link.search}${link.hash}`;
  } catch {
    return url;
  }
}

function isClientCallback(callback: string): boolean {
  const path = new URL(callback, "http://x");
  return path.pathname.startsWith("/ingresar") || (path.pathname === "/restablecer" && path.searchParams.get("para") === "cliente");
}
