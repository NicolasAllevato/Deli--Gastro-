import { syncCatalog } from "./catalog-sync";
import { syncCustomers, syncSales } from "./sales-sync.ts";
import { parseSalesRange } from "./sales.ts";
import { listRetryable, type DbEnv } from "./db";
import { listFudoCategories, listFudoPaymentMethods, listFudoProducts, type FudoEnv } from "./fudo";
import { reviewCanceledSales } from "./canceled-review.ts";
import { CRON_PATH, readCronRun, signCronRun } from "./cron-entry.ts";
import { cronSchedule } from "./cron-schedule.ts";
import { cronOrderIds, syncOrder, type OrdersEnv } from "./orders-sync";
import { describeWebhookShape, parseFudoWebhook } from "./payload";
import { handleWrite, isWriteRoute, type WriteEnv } from "./sales-write";
import { hmacHex, verifyHmacHex } from "./signature";

export interface Env extends FudoEnv, DbEnv, WriteEnv, OrdersEnv {
  /** Este mismo Worker: el cron se llama por acá para correr en la región de [placement]. */
  SELF: Fetcher;
  APP_URL: string;
  /** Compartido con la app (FUDO_GATEWAY_SECRET en la app de Cloudflare, opsyn-dely): firma x-gateway-signature en los dos sentidos. */
  FUDO_GATEWAY_SECRET: string;
  /** "1" activa el sync automático del catálogo en el cron (cada 15 min). El botón del admin funciona siempre. */
  CATALOG_CRON?: string;
  /** "1" importa las ventas de delivery y take away de Fudo en cada corrida del cron (cada minuto; ventana corta salvo cada 5). */
  SALES_CRON?: string;
  /** "1" importa los clientes de Fudo una vez por hora. */
  CUSTOMERS_CRON?: string;
  /** "1" para loguear el cuerpo completo del webhook (trae datos del cliente). Solo mientras se ajusta el parser. */
  DEBUG_WEBHOOK_BODY?: string;
}

const SIGNATURE_HEADER = "x-gateway-signature";

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const errorMessage = (e: unknown): string => (e instanceof Error ? e.message : String(e));

async function handleSync(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const raw = await request.text();
  if (!(await verifyHmacHex(raw, request.headers.get(SIGNATURE_HEADER), env.FUDO_GATEWAY_SECRET))) {
    return json({ error: "Firma inválida." }, 401);
  }
  let orderId: unknown;
  try {
    orderId = (JSON.parse(raw) as { orderId?: unknown }).orderId;
  } catch {
    return json({ error: "JSON inválido." }, 400);
  }
  if (typeof orderId !== "string" || !/^[0-9a-f-]{36}$/i.test(orderId)) return json({ error: "orderId inválido." }, 400);
  // La app corta a los 4 s: sin waitUntil, una respuesta lenta de Fudo perdería el id del pedido ya creado.
  const result = syncOrder(env, orderId);
  ctx.waitUntil(result);
  return json({ result: await result });
}

/** Webhook de Fudo: se valida la firma con el clientSecret y la app aplica el estado. */
async function handleWebhook(request: Request, env: Env): Promise<Response> {
  const raw = await request.text();
  if (!(await verifyHmacHex(raw, request.headers.get("fudo-signature"), env.FUDO_CLIENT_SECRET))) {
    return json({ error: "Firma inválida." }, 401);
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ error: "JSON inválido." }, 400);
  }
  const parsed = parseFudoWebhook(body, request.headers.get("fudo-event"));
  // El cuerpo puede traer nombre, teléfono y dirección del cliente: por defecto solo se loguean las claves.
  const keys = body && typeof body === "object" ? Object.keys(body) : [];
  const logged = env.DEBUG_WEBHOOK_BODY === "1" ? { parsed, body } : { parsed, keys };
  console.log("[fudo.webhook]", JSON.stringify(logged).slice(0, 2000));
  if (!parsed.event || (parsed.fudoOrderId === null && parsed.externalId === null)) {
    // Sin datos personales: solo claves, tipos y ids, para ajustar el parser con la próxima prueba.
    console.warn("[fudo.webhook] formato no reconocido", JSON.stringify(describeWebhookShape(body)).slice(0, 1500));
    return json({ received: true, ignored: "formato no reconocido" });
  }

  const forward = JSON.stringify({
    event: parsed.event,
    ...(parsed.externalId ? { orderId: parsed.externalId } : {}),
    ...(parsed.fudoOrderId !== null ? { fudoOrderId: parsed.fudoOrderId } : {}),
  });
  const res = await fetch(`${env.APP_URL}/api/integrations/fudo/status`, {
    method: "POST",
    headers: { "content-type": "application/json", [SIGNATURE_HEADER]: await hmacHex(forward, env.FUDO_GATEWAY_SECRET) },
    body: forward,
  });
  // 5xx de la app → 502 para que Fudo reintente; el resto (incluido 400 por evento desconocido) se da por recibido.
  if (res.status >= 500) return json({ error: "La app no pudo aplicar el estado." }, 502);
  // Fudo autoconfirma antes de que markSent guarde fudo_order_id: un 404 puede ser esa carrera, así que Fudo tiene que poder reintentar.
  if (res.status === 404) return json({ error: "El pedido todavía no está registrado en la app." }, 503);
  return json({ received: true, app: res.status });
}

const CATALOG_LISTS = {
  "/products": listFudoProducts,
  "/product-categories": listFudoCategories,
  "/payment-methods": listFudoPaymentMethods,
} as const;

/** Catálogos de Fudo para la pantalla de mapeo. La app firma el path. */
async function handleCatalog(request: Request, env: Env, path: keyof typeof CATALOG_LISTS): Promise<Response> {
  if (!(await verifyHmacHex(path, request.headers.get(SIGNATURE_HEADER), env.FUDO_GATEWAY_SECRET))) {
    return json({ error: "Firma inválida." }, 401);
  }
  try {
    return json(await CATALOG_LISTS[path](env));
  } catch (e) {
    return json({ error: errorMessage(e) }, 502);
  }
}

/** Sincroniza el catálogo de Fudo con la app a pedido (la app firma el path `/catalog-sync`). */
async function handleCatalogSync(request: Request, env: Env): Promise<Response> {
  if (!(await verifyHmacHex("/catalog-sync", request.headers.get(SIGNATURE_HEADER), env.FUDO_GATEWAY_SECRET))) {
    return json({ error: "Firma inválida." }, 401);
  }
  try {
    // `?dry=1`: solo calcula el plan (no escribe). La firma cubre el path sin la query.
    const dryRun = new URL(request.url).searchParams.get("dry") === "1";
    return json({ result: await syncCatalog(env, dryRun) });
  } catch (e) {
    return json({ error: errorMessage(e) }, 502);
  }
}

type SignedJob = "/catalog-sync" | "/sales-sync" | "/customers-sync";

/** Sync a pedido de ventas o clientes (la app firma el path). `?dry=1` solo calcula. */
async function handleSignedSync(request: Request, env: Env, path: SignedJob, run: (dry: boolean) => Promise<unknown>): Promise<Response> {
  if (!(await verifyHmacHex(path, request.headers.get(SIGNATURE_HEADER), env.FUDO_GATEWAY_SECRET))) {
    return json({ error: "Firma inválida." }, 401);
  }
  try {
    return json({ result: await run(new URL(request.url).searchParams.get("dry") === "1") });
  } catch (e) {
    return json({ error: errorMessage(e) }, 502);
  }
}

async function handleCron(request: Request, env: Env): Promise<Response> {
  const run = await readCronRun(await request.text(), request.headers.get(SIGNATURE_HEADER), env.FUDO_GATEWAY_SECRET);
  if ("error" in run) return json({ error: run.error }, run.status);
  await runCron(env, run.scheduledTime);
  return json({ ok: true });
}

async function runCron(env: Env, scheduledTime: number): Promise<void> {
  const scheduled = new Date(scheduledTime);
  const when = cronSchedule(scheduled.getUTCMinutes(), scheduled.getUTCHours());
  if (when.full) {
    try {
      for (const id of await cronOrderIds(env, () => listRetryable(env))) {
        try {
          await syncOrder(env, id);
        } catch (e) {
          console.error("[fudo.cron]", id, errorMessage(e));
        }
      }
    } catch (e) {
      console.error("[fudo.cron] reintentos", errorMessage(e));
    }
  }
  if (env.SALES_CRON === "1") {
    try {
      await syncSales(env, false, null, { quick: !when.full });
    } catch (e) {
      console.error("[fudo.sales]", errorMessage(e));
    }
  }
  if (env.SALES_CRON === "1" && when.canceledReview) {
    try {
      await reviewCanceledSales(env);
    } catch (e) {
      console.error("[fudo.canceled]", errorMessage(e));
    }
  }
  if (env.CUSTOMERS_CRON === "1" && when.customers) {
    try {
      await syncCustomers(env);
    } catch (e) {
      console.error("[fudo.customers]", errorMessage(e));
    }
  }
  if (env.CATALOG_CRON === "1" && when.catalog) {
    try {
      await syncCatalog(env);
    } catch (e) {
      console.error("[fudo.catalog]", errorMessage(e));
    }
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const { pathname } = new URL(request.url);
    // Escrituras de ventas (POST /sales, PATCH /sales/:id/state, POST /payments): gate ENABLE_WRITES.
    if (isWriteRoute(request.method, pathname)) return handleWrite(request, env);
    if (request.method === "POST" && pathname === "/catalog-sync") return handleCatalogSync(request, env);
    if (request.method === "POST" && pathname === "/sales-sync") return handleSignedSync(request, env, "/sales-sync", (dry) => syncSales(env, dry, parseSalesRange(new URL(request.url).searchParams)));
    if (request.method === "POST" && pathname === "/customers-sync") return handleSignedSync(request, env, "/customers-sync", (dry) => syncCustomers(env, dry));
    if (request.method === "POST" && pathname === CRON_PATH) return handleCron(request, env);
    if (request.method === "POST" && pathname === "/sync") return handleSync(request, env, ctx);
    if (request.method === "POST" && pathname === "/webhook") return handleWebhook(request, env);
    if (request.method === "GET" && (pathname === "/products" || pathname === "/product-categories" || pathname === "/payment-methods")) {
      return handleCatalog(request, env, pathname);
    }
    if (request.method === "GET" && pathname === "/health") return json({ ok: true });
    return json({ error: "No encontrado." }, 404);
  },

  /** Cloudflare corre los cron en cualquier parte del mundo y Fudo rechaza Asia (403): el trabajo se hace en `fetch`, que respeta [placement]. */
  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    const { body, signature } = await signCronRun(controller.scheduledTime, env.FUDO_GATEWAY_SECRET);
    const res = await env.SELF.fetch(`https://interno${CRON_PATH}`, {
      method: "POST",
      headers: { [SIGNATURE_HEADER]: signature },
      body,
    });
    if (!res.ok) console.error(`[fudo.cron] la corrida respondió ${res.status}`);
  },
} satisfies ExportedHandler<Env>;
