/** Armado de dependencias reales de las promos del sitio (D1, clave, bucket) y publicación en segundo plano al guardar. */
import { sitePromosApp, sitePublishApp, systemActor, type Actor, type PromosSource } from "@/lib/data";
import { createGambetaClient, readGambetaApiKey } from "./client";
import { publishPromos } from "./promos";

export async function promosSource(actor: Actor): Promise<PromosSource> {
  return (await sitePromosApp.repo(actor)).source;
}

/** Ids de promos del sitio vinculadas a un producto de la app. */
export function linkedPromoIds(links: ReadonlyArray<{ kind: string; siteId: string }>): Set<string> {
  return new Set(links.filter((l) => l.kind === "promotion").map((l) => l.siteId));
}

async function inBackground(task: Promise<unknown>): Promise<void> {
  try {
    const { getCloudflareContext } = await import("@opennextjs/cloudflare");
    getCloudflareContext().ctx.waitUntil(task);
  } catch {
    // Sin contexto de Cloudflare (dev/tests): la promesa sigue sola; su error ya está capturado.
  }
}

/**
 * Una promo se guardó en la app: se publica en el sitio sin demorar la respuesta.
 * Nunca lanza: un fallo queda en el log y la próxima corrida automática lo reintenta.
 */
export function publishPromosChange(): void {
  if (!readGambetaApiKey()) return;
  const actor = systemActor("publicación al sitio por cambio de promos");
  const task = (async () => {
    const source = await promosSource(actor);
    const links = await (await sitePublishApp.store(actor)).listLinks();
    const result = await publishPromos(createGambetaClient({ apiKey: readGambetaApiKey() }), source, { publicBaseUrl: process.env.R2_PUBLIC_BASE_URL }, linkedPromoIds(links));
    if (result.status === "error") console.error("[sitio-publish] promos", result.error ?? "");
  })().catch((err: unknown) => console.error("[sitio-publish] promos", err instanceof Error ? err.message : err));
  void inBackground(task);
}
