import type { SqlDatabase } from "../../../src/lib/data/sql.ts";
import { recordCronRun } from "../../../src/lib/data/cron-runs.ts";

export interface Env {
  /** Base D1 deli-gastro: acá queda el registro de cada corrida (`cron_runs`). Opcional: sin binding solo se loguea. */
  DB?: SqlDatabase;
  /** URL pública de la app Next.js, sin barra final. */
  BASE_URL: string;
  /** Mismo valor que CRON_SECRET en la app. */
  CRON_SECRET: string;
}

const WORKER = "encuestas-cron";
const ENDPOINT = "/api/cron/surveys";
const DAILY_SUMMARY_ENDPOINT = "/api/cron/daily-summary";
const SITE_PUBLISH_ENDPOINT = "/api/cron/sitio-publish";
const WINBACK_ENDPOINT = "/api/cron/volver";
const TIMEOUT_MS = 50_000;

/** Arma la URL de un endpoint; lanza si la variable falta o no es https (el secreto no viaja en claro). */
function endpointUrl(baseUrl: string | undefined, path: string): string {
  const base = (baseUrl ?? "").trim().replace(/\/+$/, "");
  if (!/^https:\/\/.+/.test(base)) {
    throw new Error("BASE_URL no está configurada (URL pública de la app, con https://).");
  }
  return `${base}${path}`;
}

export const surveysUrl = (baseUrl: string | undefined): string => endpointUrl(baseUrl, ENDPOINT);
export const dailySummaryUrl = (baseUrl: string | undefined): string => endpointUrl(baseUrl, DAILY_SUMMARY_ENDPOINT);

export const sitePublishUrl = (baseUrl: string | undefined): string => endpointUrl(baseUrl, SITE_PUBLISH_ENDPOINT);
export const winbackUrl = (baseUrl: string | undefined): string => endpointUrl(baseUrl, WINBACK_ENDPOINT);

/** «Te extrañamos»: la app decide interruptor, horario, una vez por día y tope; este Worker solo es el reloj. */
export async function triggerWinback(env: Env, fetchImpl: typeof fetch = fetch): Promise<unknown> {
  return callApp(env, winbackUrl(env.BASE_URL), fetchImpl);
}

/** Publica al sitio web los cambios de la app (precios, ocultos y fotos). */
export async function triggerSitePublish(env: Env, fetchImpl: typeof fetch = fetch): Promise<unknown> {
  return callApp(env, sitePublishUrl(env.BASE_URL), fetchImpl);
}

/** Llama al endpoint de la app. Lanza ante cualquier respuesta que no sea 2xx para que quede en los logs. */
export async function triggerSurveys(env: Env, fetchImpl: typeof fetch = fetch): Promise<unknown> {
  return callApp(env, surveysUrl(env.BASE_URL), fetchImpl);
}

/** Dispara el resumen diario; la app decide si ya pasó la hora de cierre y evita el envío doble. */
export async function triggerDailySummary(env: Env, fetchImpl: typeof fetch = fetch): Promise<unknown> {
  return callApp(env, dailySummaryUrl(env.BASE_URL), fetchImpl);
}

async function callApp(env: Env, url: string, fetchImpl: typeof fetch): Promise<unknown> {
  if (!env.CRON_SECRET) throw new Error("CRON_SECRET no está configurado.");

  const res = await fetchImpl(url, {
    method: "GET",
    headers: { authorization: `Bearer ${env.CRON_SECRET}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`La app respondió ${res.status}: ${text.slice(0, 300)}`);

  try {
    return JSON.parse(text);
  } catch {
    return text.slice(0, 300);
  }
}

/** Cuántas encuestas envió la app (`{ sent }`), o null si la respuesta no lo informa. */
export function processedOf(result: unknown): number | null {
  const sent = result && typeof result === "object" ? (result as { sent?: unknown }).sent : undefined;
  return typeof sent === "number" ? sent : null;
}

/** Status HTTP que callApp deja en el mensaje ("La app respondió 500: ..."), o null si fue otro error (red, timeout). */
export function statusOf(message: string): number | null {
  const m = /^La app respondió (\d{3})/.exec(message);
  return m ? Number(m[1]) : null;
}

/**
 * Worker cron (cada 15 min): dispara en la app cuatro tareas: encuestas post-entrega, resumen diario,
 * publicación al sitio y «te extrañamos». La app decide qué corresponde, la ventana horaria y evita los envíos dobles;
 * este Worker solo es el reloj.
 *
 * Deploy: ver README.md de este directorio.
 */
export default {
  async scheduled(_event: unknown, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }): Promise<void> {
    // Cada tarea va por su lado: si falla una, la otra igual corre. Cada corrida queda en cron_runs (ok o error).
    const run = (name: string, task: Promise<unknown>) =>
      task.then(
        async (result) => {
          console.log(`[encuestas-cron] ${name} ok`, JSON.stringify(result));
          await recordCronRun(env.DB, { worker: WORKER, job: name, ok: true, processed: processedOf(result), detail: result });
        },
        async (error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          console.error(`[encuestas-cron] ${name} falló`, message);
          await recordCronRun(env.DB, { worker: WORKER, job: name, ok: false, error: message, detail: { status: statusOf(message) } });
        },
      );
    ctx.waitUntil(Promise.all([run("encuestas", triggerSurveys(env)), run("resumen-diario", triggerDailySummary(env)), run("sitio-publish", triggerSitePublish(env)), run("te-extranamos", triggerWinback(env))]));
  },
};
