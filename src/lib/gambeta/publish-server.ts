/** Armado de dependencias reales del ejecutor (D1, clave del sitio, bucket público) y disparo en segundo plano. */
import { dataFor, sitePublishApp, systemActor, type Actor } from "@/lib/data";
import { createAdminClient } from "@/utils/supabase/admin";
import { clientFor, loadWhatsAppSettings } from "@/lib/whatsapp/config";
import type { BusinessSource } from "./business";
import { createGambetaClient, readGambetaApiKey } from "./client";
import { runPublish, runPublishBusiness, type PublishDeps, type PublishOutcome, type PublishOptions } from "./publish";

/** Config del local y número conectado del bot (en vivo: el número no se guarda en la app). */
export function businessSource(actor: Actor): BusinessSource {
  return {
    readConfig: async () => Object.fromEntries((await (await dataFor(actor)).catalog.listConfig()).map((r) => [r.key, r.value])),
    readWhatsappNumber: async () => {
      try {
        const wa = clientFor(await loadWhatsAppSettings(createAdminClient()));
        return wa ? (await wa.getPhoneInfo()).display_phone_number ?? null : null;
      } catch {
        return null;
      }
    },
  };
}

export async function publishDeps(actor: Actor): Promise<PublishDeps> {
  return {
    business: businessSource(actor),
    store: await sitePublishApp.store(actor),
    client: createGambetaClient({ apiKey: readGambetaApiKey() }),
    publicBaseUrl: process.env.R2_PUBLIC_BASE_URL,
  };
}

export async function runPublishAs(actor: Actor, opts: PublishOptions): Promise<PublishOutcome> {
  return runPublish(await publishDeps(actor), opts);
}

/** Deja trabajo corriendo después de la respuesta (Workers `waitUntil`); fuera de Cloudflare no demora nada. */
async function inBackground(task: Promise<unknown>): Promise<void> {
  try {
    const { getCloudflareContext } = await import("@opennextjs/cloudflare");
    getCloudflareContext().ctx.waitUntil(task);
  } catch {
    // Sin contexto de Cloudflare (dev/tests): la promesa sigue sola; su error ya está capturado.
  }
}

/**
 * Un producto cambió en la app: si está vinculado al sitio, publica sus cambios sin demorar la respuesta.
 * Nunca lanza: un fallo queda en el log y la próxima corrida automática lo reintenta.
 */
export function publishProductChange(appProductId: string): void {
  if (!readGambetaApiKey()) return;
  const task = runPublishAs(systemActor("publicación al sitio por cambio en la app"), { trigger: "cambio", onlyAppProductIds: [appProductId] })
    .catch((err: unknown) => console.error("[sitio-publish] cambio", err instanceof Error ? err.message : err));
  void inBackground(task);
}

/**
 * Los datos del local cambiaron en la app: se publican al sitio sin demorar la respuesta.
 * Nunca lanza: un fallo queda en el log y la próxima corrida automática lo reintenta.
 */
export function publishBusinessChange(): void {
  if (!readGambetaApiKey()) return;
  const task = publishDeps(systemActor("publicación al sitio por cambio de datos del local"))
    .then((deps) => runPublishBusiness(deps))
    .then((result) => {
      if (result.status === "error") console.error("[sitio-publish] datos del local", "error" in result ? result.error : "");
    })
    .catch((err: unknown) => console.error("[sitio-publish] datos del local", err instanceof Error ? err.message : err));
  void inBackground(task);
}
