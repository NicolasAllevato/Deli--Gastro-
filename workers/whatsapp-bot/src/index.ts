import { verifyChallenge } from "./verify.ts";
import { handleWebhookEvents } from "./entry.ts";
import { parseWebhook } from "../../../src/lib/whatsapp/payload.ts";
import { parseCoexistence } from "../../../src/lib/whatsapp/coexistence.ts";
import { verifySignature } from "../../../src/lib/whatsapp/signature.ts";
import { processTurn } from "./bot/turn.ts";
import { createOrdersClient } from "./orders/client.ts";
import { createSiteCatalogReader } from "./orders/site-catalog.ts";
import { audioTranscriber, whatsappClient } from "./bot/channels.ts";
import type { RunModel } from "./ai/models.ts";
import { openAiRunModel, routedRunModel } from "./ai/openai.ts";
import type { BufferedMessage } from "./batching.ts";
import type { ConversationBuffer, InboundTurn } from "./conversation-buffer.ts";
import { d1BotRepo, d1InboundRepo } from "./repo/d1.ts";
import type { SqlDatabase } from "../../../src/lib/data/sql.ts";
import { loadD1BotSecrets, type BotSecrets } from "./secrets-d1.ts";
import { safeError, workerLog } from "./privacy.ts";
import { d1Ledger, handleDeadTurn, onceSend, turnKey } from "./turn-ledger.ts";
import { REPLIES } from "./bot/prompts.ts";
import { loadProvider, openwaChannel, resolveChannel, type OpenWAEnv } from "./provider.ts";
import { checkOpenWAWebhook, OPENWA_SIGNATURE_HEADER } from "./openwa-webhook.ts";
import { openAiJudge, runNightlyLearning } from "./learning/nightly.ts";
import { handleWebChat, isWebChatRequest } from "./web-chat-route.ts";
import { webChatTurn } from "./bot/web-chat.ts";
import { handleTestChat, isTestChatRequest } from "./test-chat-route.ts";
import { testChatTurn } from "./bot/test-chat.ts";
import { claimNonce } from "../../../src/lib/data/bot-nonces.ts";

export { ConversationBuffer } from "./conversation-buffer.ts";

export interface Env extends OpenWAEnv {
  /** Base D1 `deli-gastro`. */
  D1: D1Database;
  AI: Ai;
  /** Service binding al Worker de la app (opsyn-dely) para /api/internal/bot/*. */
  APP?: Fetcher;
  /** Apilador por conversación: un Durable Object por teléfono. */
  BUFFER: DurableObjectNamespace<ConversationBuffer>;
  INBOUND: Queue<InboundTurn>;
  /** URL pública de la app (links permitidos en las respuestas del bot). */
  APP_URL: string;
  /** Dirección del portal del cliente (pedidos.la-gambeta.com): los links de pedido del bot salen de acá. Sin ella, APP_URL. */
  PORTAL_URL?: string;
  /** Respaldo de los secretos de Meta si no están guardados (cifrados) en D1. */
  WHATSAPP_APP_SECRET?: string;
  WHATSAPP_VERIFY_TOKEN?: string;
  WHATSAPP_PHONE_NUMBER_ID?: string;
  WHATSAPP_ACCESS_TOKEN?: string;
  /** Clave AES-GCM (32 bytes base64) para leer `integration_settings` de D1; la misma que en opsyn-dely. */
  SETTINGS_ENC_KEY?: string;
  /** Secret (wrangler secret put BOT_INTERNAL_SECRET, >= 32 caracteres, igual al de la app en Cloudflare). Sin él los pedidos quedan apagados. */
  BOT_INTERNAL_SECRET?: string;
  /** Secret (wrangler secret put OPENAI_API_KEY). Clasificador y respondedor (gpt-6-luna) y aprendizaje nocturno; sin él el bot usa Workers AI. */
  OPENAI_API_KEY?: string;
  /** URL pública del sitio (su catálogo da el nombre de lo que el cliente pidió allá). Sin ella, https://www.la-gambeta.com. */
  SITE_PUBLIC_URL?: string;
  /** Bucket privado de fotos de reclamos (deli-gastro-reclamos). Sin él las fotos no se guardan; el reclamo sí. */
  RECLAMOS?: R2Bucket;
}

const WEBHOOK_PATH = "/webhook";
const OPENWA_WEBHOOK_PATH = "/openwa/webhook";
/** Meta manda notificaciones chicas; un cuerpo más grande no es de Meta. */
const MAX_BODY_BYTES = 256 * 1024;
function d1Db(env: Env): SqlDatabase {
  if (!env.D1) throw new Error("Falta el binding D1");
  return env.D1 as unknown as SqlDatabase;
}

/** Secretos del bot: lo guardado (cifrado) en D1 gana; el respaldo son los Worker secrets. */
function botSecrets(env: Env): Promise<BotSecrets> {
  return loadD1BotSecrets(d1Db(env), env);
}

/** Salud: confirma que llega a la base y cuánto tarda (sin datos sensibles). */
async function health(env: Env): Promise<Response> {
  const started = Date.now();
  try {
    await d1Db(env).prepare("SELECT bot_paused_until FROM wa_conversations LIMIT 0").all();
    return Response.json({ ok: true, schema: true, dbMs: Date.now() - started, backend: "d1" });
  } catch (error: unknown) {
    console.error("[whatsapp-bot] health d1", error instanceof Error ? error.message : error);
    return Response.json({ ok: false }, { status: 503 });
  }
}

async function verifyWebhook(url: URL, env: Env): Promise<Response> {
  const challenge = verifyChallenge(url.searchParams, (await botSecrets(env)).verifyToken);
  return challenge === null ? new Response("Forbidden", { status: 403 }) : new Response(challenge);
}

/** Procesa en segundo plano lo que ya respondimos con 200 (Meta no espera). */
async function processEvents(rawBody: string, phoneNumberId: string | null, env: Env): Promise<void> {
  const payload = JSON.parse(rawBody) as unknown;
  const events = [...parseCoexistence(payload), ...parseWebhook(payload)];
  if (events.length === 0) return;
  const log = workerLog;
  await handleWebhookEvents(events, {
    repo: d1InboundRepo(d1Db(env), log),
    phoneNumberId,
    buffer: (phone: string, message: BufferedMessage) => env.BUFFER.get(env.BUFFER.idFromName(phone)).add(phone, message),
    log,
  });
}

/** POST de Meta: firma HMAC del cuerpo crudo → 200 inmediato → guardar y apilar en segundo plano. */
async function receiveWebhook(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return new Response("Payload too large", { status: 413 });
  const rawBody = await req.text();
  if (rawBody.length > MAX_BODY_BYTES) return new Response("Payload too large", { status: 413 });

  const secrets = await botSecrets(env);
  // Sin App Secret configurado se rechaza todo (falla cerrado).
  if (!verifySignature(rawBody, req.headers.get("x-hub-signature-256"), secrets.appSecret ?? "")) {
    return new Response("Unauthorized", { status: 401 });
  }

  ctx.waitUntil(
    processEvents(rawBody, secrets.phoneNumberId, env).catch((error: unknown) =>
      console.error("[whatsapp-bot] webhook", safeError(error)),
    ),
  );
  return new Response("OK");
}

/**
 * POST de OpenWA (solo pruebas): activo únicamente con el proveedor "openwa". Firma HMAC (X-OpenWA-Signature)
 * del secreto OPENWA_WEBHOOK_SECRET + ventana anti-replay; después sigue el mismo camino que Meta.
 */
async function receiveOpenWAWebhook(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return new Response("Payload too large", { status: 413 });
  const rawBody = await req.text();
  if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) return new Response("Payload too large", { status: 413 });

  // Primero la firma (no se toca D1 por pedidos sin autenticar); recién después el proveedor.
  const checked = checkOpenWAWebhook(rawBody, req.headers.get(OPENWA_SIGNATURE_HEADER), env.OPENWA_WEBHOOK_SECRET, Date.now());
  if (!checked.ok) return new Response(checked.reason, { status: checked.status });
  const channel = openwaChannel(env);
  if (!channel || (await loadProvider(d1Db(env))) !== "openwa") return new Response("Webhook not configured", { status: 403 });

  if (checked.events.length > 0) {
    const log = workerLog;
    ctx.waitUntil(
      handleWebhookEvents(checked.events, {
        repo: d1InboundRepo(d1Db(env), log),
        // El filtro por número queda atado a la sesión de OpenWA configurada.
        phoneNumberId: channel.cfg.sessionId,
        buffer: (phone: string, message: BufferedMessage) => env.BUFFER.get(env.BUFFER.idFromName(phone)).add(phone, message),
        log,
      }).catch((error: unknown) => console.error("[whatsapp-bot] openwa webhook", safeError(error))),
    );
  }
  return new Response("OK");
}

/** Lector del catálogo del sitio: la caché vive mientras viva el Worker, así no se pide en cada pedido. */
let siteCatalogReader: ReturnType<typeof createSiteCatalogReader> | null = null;
const siteCatalogFor = (env: Env): ReturnType<typeof createSiteCatalogReader> =>
  (siteCatalogReader ??= createSiteCatalogReader({ baseUrl: env.SITE_PUBLIC_URL?.trim() || undefined }));

/** Cliente de pedidos solo si hay un secreto utilizable (>= 32 caracteres, igual que exige la app). */
function ordersClientFor(env: Env) {
  const secret = env.BOT_INTERNAL_SECRET?.trim() ?? "";
  if (secret.length < 32) return undefined;
  // Con service binding la llamada va directo al Worker de la app: un Worker no puede pedirle por internet a otro
  // Worker de la misma zona (la-gambeta.com) y fallaba con `network`. Sin binding (tests, otros entornos) usa fetch.
  const fetchImpl = env.APP ? ((input: RequestInfo | URL, init?: RequestInit) => env.APP!.fetch(input, init)) as typeof fetch : undefined;
  return createOrdersClient({ baseUrl: env.APP_URL, secret, log: workerLog, fetchImpl });
}

/** Fotos de reclamos: hasta 5 MB, solo imágenes. Clave `reclamos/<ticket>/<uuid>.<ext>` en el bucket privado. */
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const PHOTO_EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

function photoStore(bucket: R2Bucket, wa: ReturnType<typeof whatsappClient>) {
  return async (ticketId: string, mediaId: string): Promise<string | null> => {
    const media = await wa.downloadMedia(mediaId, MAX_PHOTO_BYTES);
    const type = media.mimeType.split(";")[0].trim().toLowerCase();
    const ext = PHOTO_EXT[type];
    if (!ext) return null;
    const key = `reclamos/${ticketId}/${crypto.randomUUID()}.${ext}`;
    await bucket.put(key, media.data, { httpMetadata: { contentType: type } });
    return key;
  };
}

/** Canal de salida según el proveedor del panel (Meta por defecto; OpenWA con secrets incompletos cae a Meta). */
async function outboundChannel(db: SqlDatabase, env: Env) {
  return resolveChannel({
    provider: await loadProvider(db),
    openwa: openwaChannel(env),
    log: workerLog,
    meta: async () => {
      const secrets = await loadD1BotSecrets(db, env);
      if (!secrets.accessToken || !secrets.phoneNumberId) return null;
      const wa = whatsappClient(secrets.accessToken, secrets.phoneNumberId);
      return { wa, sendText: (phone: string, text: string) => wa.sendText(phone, text) };
    },
  });
}

/** Modelos de los turnos: OpenAI primero; si falla o falta la clave, cada llamada cae sola al modelo de respaldo de Workers AI (runWithFallback). */
function botRunModel(env: Env): RunModel {
  const workersAi: RunModel = (model, input) => env.AI.run(model as Parameters<Ai["run"]>[0], input as never);
  return routedRunModel(workersAi, openAiRunModel(env.OPENAI_API_KEY?.trim() ?? ""));
}

/** Consumidor de `wa-inbound` un turno agrupado → una respuesta. */
async function consumeTurns(batch: MessageBatch<InboundTurn>, env: Env): Promise<void> {
  const db = d1Db(env);
  const channel = await outboundChannel(db, env);
  if (!channel) {
    console.error("[whatsapp-bot] falta la conexión del proveedor activo (token de Meta u OpenWA): los turnos quedan para reintentar");
    batch.retryAll({ delaySeconds: 60 });
    return;
  }
  const { wa, sendText } = channel;
  const deps = {
    repo: d1BotRepo(db, workerLog),
    run: botRunModel(env),
    // OpenWA (sin `wa`): sin audios ni fotos; el bot responde solo con texto.
    transcribe: wa ? audioTranscriber(env.AI, wa) : async () => null,
    send: sendText,
    appUrl: env.APP_URL,
    portalUrl: env.PORTAL_URL,
    orders: ordersClientFor(env),
    siteCatalog: siteCatalogFor(env),
    signupLinkSecret: env.BOT_INTERNAL_SECRET?.trim() || undefined,
    storePhoto: env.RECLAMOS && wa ? photoStore(env.RECLAMOS, wa) : undefined,
    log: workerLog,
  };
  // En orden: dos turnos de la misma conversación nunca se responden a la vez dentro del lote.
  const ledger = d1Ledger(db);
  for (const message of batch.messages) {
    try {
      // Cada respuesta del turno sale una sola vez aunque la cola lo reintente.
      const send = onceSend(deps.send, ledger, turnKey(message.body));
      const outcome = await processTurn(message.body, { ...deps, send });
      console.log("[whatsapp-bot] turno", outcome);
      message.ack();
    } catch (error: unknown) {
      console.error("[whatsapp-bot] turno con error", safeError(error));
      message.retry({ delaySeconds: 10 });
    }
  }
}

/** Chat del portal cliente: misma IA y mismas herramientas de lectura del bot, sin WhatsApp ni pedidos. */
function webChat(req: Request, env: Env): Promise<Response> {
  const db = d1Db(env);
  const run = botRunModel(env);
  const repo = d1BotRepo(db, workerLog);
  return handleWebChat(req, {
    secrets: [env.BOT_INTERNAL_SECRET?.trim() ?? ""],
    claimNonce: (nonce, nowMs) => claimNonce(db, nonce, nowMs),
    run: (clientId, message) => webChatTurn(clientId, message, { repo, run, appUrl: env.APP_URL, portalUrl: env.PORTAL_URL, log: workerLog }),
    nowMs: Date.now(),
  });
}

/** Probador del admin: el mismo agente de WhatsApp, sin escribir en la base ni mandar mensajes. */
function testChat(req: Request, env: Env): Promise<Response> {
  const db = d1Db(env);
  const run = botRunModel(env);
  const repo = d1BotRepo(db, workerLog);
  return handleTestChat(req, {
    secrets: [env.BOT_INTERNAL_SECRET?.trim() ?? ""],
    claimNonce: (nonce, nowMs) => claimNonce(db, nonce, nowMs),
    run: (history) => testChatTurn(history, { repo, run, appUrl: env.APP_URL, portalUrl: env.PORTAL_URL, log: workerLog }),
    nowMs: Date.now(),
  });
}

const DEAD_LETTER_QUEUE = "wa-inbound-dlq";

/** Turnos que agotaron los reintentos: aviso único al cliente + takeover (el local lo ve en el panel). */
async function consumeDeadTurns(batch: MessageBatch<InboundTurn>, env: Env): Promise<void> {
  const db = d1Db(env);
  const channel = await outboundChannel(db, env);
  if (!channel) {
    batch.retryAll({ delaySeconds: 300 });
    return;
  }
  const deps = { repo: d1BotRepo(db, workerLog), ledger: d1Ledger(db), send: channel.sendText, failureText: REPLIES.failure, log: workerLog };
  for (const message of batch.messages) {
    try {
      console.log("[whatsapp-bot] DLQ", await handleDeadTurn(message.body, deps));
      message.ack();
    } catch (error: unknown) {
      console.error("[whatsapp-bot] DLQ con error", safeError(error));
      message.retry({ delaySeconds: 60 });
    }
  }
}

/** Cron nocturno: analiza las conversaciones del día y deja aprendizajes pendientes. */
async function nightlyLearning(env: Env): Promise<void> {
  const key = env.OPENAI_API_KEY?.trim();
  await runNightlyLearning({ db: d1Db(env), judge: key ? openAiJudge(key) : null, log: workerLog });
}

export default {
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(nightlyLearning(env).catch((error: unknown) => console.error("[whatsapp-bot] aprendizaje nocturno", safeError(error))));
  },

  async queue(batch: MessageBatch<InboundTurn>, env: Env): Promise<void> {
    if (batch.queue === DEAD_LETTER_QUEUE) {
      await consumeDeadTurns(batch, env);
      return;
    }
    await consumeTurns(batch, env);
  },

  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);

    if (url.pathname === "/health" && req.method === "GET") return health(env);
    if (url.pathname === WEBHOOK_PATH && req.method === "GET") return verifyWebhook(url, env);
    if (url.pathname === WEBHOOK_PATH && req.method === "POST") return receiveWebhook(req, env, ctx);
    if (url.pathname === OPENWA_WEBHOOK_PATH && req.method === "POST") return receiveOpenWAWebhook(req, env, ctx);

    // Solo por el service binding (host "whatsapp-bot"): desde bot.la-gambeta.com no se expone.
    if (isWebChatRequest(url)) return webChat(req, env);
    if (isTestChatRequest(url)) return testChat(req, env);

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env, InboundTurn>;
