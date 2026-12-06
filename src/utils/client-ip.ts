/** IP del cliente (sin dependencias, usable desde la capa de datos y los tests). */
const isWorkersRuntime = (): boolean => typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers";

export function getClientIp(req: Request, workers: boolean = isWorkersRuntime()): string {
  // En Cloudflare, cf-connecting-ip lo pone el borde y el cliente no lo puede falsear.
  const cf = req.headers.get("cf-connecting-ip")?.trim();
  if (cf) return cf;
  // En Workers sin ese header, x-forwarded-for / x-real-ip los manda el cliente: no se confía en ellos.
  if (workers) return "unknown";
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const ips = forwarded.split(",").map(s => s.trim()).filter(Boolean);
    return ips[ips.length - 1] ?? "unknown";
  }
  return req.headers.get("x-real-ip") ?? "unknown";
}
