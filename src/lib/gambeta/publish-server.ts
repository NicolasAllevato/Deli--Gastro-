/** Armado de dependencias reales del ejecutor (D1, clave del sitio, bucket público) y disparo en segundo plano. */
import { dataFor, demoOrD1, siteCategoriesApp, siteProductsApp, sitePublishApp, systemActor, type Actor } from "@/lib/data";
import { createAdminClient } from "@/utils/db/admin";
import { readActiveBotWhatsappNumber } from "@/lib/whatsapp/bot-number";
import { mpReadyStrict } from "@/lib/payments/mp-settings";
import type { Json } from "@/types/database";
import type { BusinessSource } from "./business";
import type { TextsSource } from "./texts";
import { createGambetaClient, readGambetaApiKey } from "./client";
import type { CategoriesSource } from "./categories";
import { runPublish, runPublishBusiness, runPublishCategories, runPublishTexts, type PublishDeps, type PublishOutcome, type PublishOptions } from "./publish";
import { promosSource } from "./promos-server";
import { promoScheduleFromConfig } from "@/lib/promos-schedule";
import { promoChoicesSource } from "./promo-choices-server";

/** Config del local y número del proveedor activo (en vivo: el número no se guarda en la app). */
export function businessSource(actor: Actor): BusinessSource {
  return {
    readConfig: async () => Object.fromEntries((await (await dataFor(actor)).catalog.listConfig()).map((r) => [r.key, r.value])),
    readWhatsappNumber: readActiveBotWhatsappNumber,
    readMercadoPagoReady: () => mpReadyStrict(),
  };
}

/** Config de textos/logo (lectura y escritura de claves internas, como PATCH /api/config). */
export function textsSource(actor: Actor): TextsSource {
  return {
    readConfig: async () => Object.fromEntries((await (await dataFor(actor)).catalog.listConfig()).map((r) => [r.key, r.value])),
    writeConfig: (rows) => writeConfigRows(actor, rows),
  };
}

/** Categorías y orden de la carta guardados en D1 (migración 0029). */
export async function categoriesSource(actor: Actor): Promise<CategoriesSource> {
  const store = await siteCategoriesApp.store(actor);
  return { read: () => store.read(), markPushed: (ids, at) => store.markPushed(ids, at), rekey: (appId, siteId) => store.rekey(appId, siteId) };
}

export async function writeConfigRows(actor: Actor, rows: Array<{ key: string; value: unknown }>): Promise<void> {
  const typed = rows.map((r) => ({ key: r.key, value: r.value as Json }));
  await demoOrD1(
    async () => {
      const { error } = await createAdminClient().from("global_config").upsert(typed, { onConflict: "key" });
      if (error) throw new Error(error.message);
    },
    async () => (await dataFor(actor)).catalog.setConfigMany(typed),
  );
}

export async function publishDeps(actor: Actor): Promise<PublishDeps> {
  const store = await sitePublishApp.store(actor);
  return {
    business: businessSource(actor),
    texts: textsSource(actor),
    categories: await categoriesSource(actor),
    promos: await promosSource(actor),
    products: (await siteProductsApp.repo(actor)).source,
    promoChoices: () => promoChoicesSource(store),
    promoSchedule: async () => promoScheduleFromConfig(Object.fromEntries((await (await dataFor(actor)).catalog.listConfig()).map((r) => [r.key, r.value]))),
    store,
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
 * El Worker de Fudo avisó que el catálogo cambió (precios, activo, altas): se publica todo al sitio sin demorar la
 * respuesta. Es una corrida completa; si ya hay otra en curso, `runPublish` responde «ocupado» y no se duplica (la
 * siguiente corrida automática lo recoge). Nunca lanza.
 */
export function publishAfterCatalogSync(): void {
  if (!readGambetaApiKey()) return;
  const task = runPublishAs(systemActor("publicación al sitio tras sincronizar el catálogo de Fudo"), { trigger: "cambio" })
    .then((outcome) => {
      if (outcome.status === "ocupado") console.warn("[sitio-publish] tras sync de Fudo: había otra publicación en curso; la recoge la próxima corrida");
    })
    .catch((err: unknown) => console.error("[sitio-publish] tras sync de Fudo", err instanceof Error ? err.message : err));
  void inBackground(task);
}

/**
 * La programación o las franjas de las promos cambiaron (Admin → Promos): se publica todo al sitio, que es donde se
 * calcula la disponibilidad de cada promo vinculada. Si hay otra corrida en curso, la recoge la siguiente. Nunca lanza.
 */
export function publishPromoScheduleChange(): void {
  if (!readGambetaApiKey()) return;
  const task = runPublishAs(systemActor("publicación al sitio por cambio de la programación de promos"), { trigger: "cambio" })
    .then((outcome) => {
      if (outcome.status === "ocupado") console.warn("[sitio-publish] programación de promos: había otra publicación en curso; la recoge la próxima corrida");
    })
    .catch((err: unknown) => console.error("[sitio-publish] programación de promos", err instanceof Error ? err.message : err));
  void inBackground(task);
}

/**
 * Un producto del sitio se guardó en la app: se publica sin demorar la respuesta. `confirmDelete` = el usuario confirmó
 * las bajas de variantes/precios de ESE producto en el diálogo; si no, nunca se elimina. Nunca lanza.
 */
export function publishSiteProductChange(siteId: string, confirmDelete: boolean): void {
  if (!readGambetaApiKey()) return;
  const task = runPublishAs(systemActor("publicación al sitio por edición de un producto"), {
    trigger: "cambio",
    onlySiteIds: [siteId],
    confirmDeletes: confirmDelete ? [siteId] : [],
  })
    .then((outcome) => {
      if (outcome.status === "ocupado") console.error("[sitio-publish] producto: había otra publicación en curso; queda para la próxima");
    })
    .catch((err: unknown) => console.error("[sitio-publish] producto", err instanceof Error ? err.message : err));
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

/**
 * Los textos o el logo cambiaron en la app: se publican al sitio sin demorar la respuesta.
 * Nunca lanza: un fallo queda en el log y la próxima corrida automática lo reintenta.
 */
export function publishTextsChange(): void {
  if (!readGambetaApiKey()) return;
  const task = publishDeps(systemActor("publicación al sitio por cambio de textos y logo"))
    .then((deps) => runPublishTexts(deps))
    .then((result) => {
      if (result.status === "error") console.error("[sitio-publish] textos y logo", "error" in result ? result.error : "");
    })
    .catch((err: unknown) => console.error("[sitio-publish] textos y logo", err instanceof Error ? err.message : err));
  void inBackground(task);
}

/**
 * Las categorías o el orden de la carta cambiaron en la app: se publican al sitio sin demorar la respuesta.
 * Nunca lanza: un fallo queda en el log y la próxima corrida automática lo reintenta.
 */
export function publishCategoriesChange(): void {
  if (!readGambetaApiKey()) return;
  const task = publishDeps(systemActor("publicación al sitio por cambio de categorías y orden"))
    .then((deps) => runPublishCategories(deps))
    .then((result) => {
      if (result.status === "error") console.error("[sitio-publish] categorías y orden", "error" in result ? result.error : "");
    })
    .catch((err: unknown) => console.error("[sitio-publish] categorías y orden", err instanceof Error ? err.message : err));
  void inBackground(task);
}
