/**
 * Reclamos del bot: se registran siempre que se pueda (un ticket por conversación, que se actualiza en vez de duplicarse; con reintentos y, si
 * igual falla, un registro `RECLAMO SIN REGISTRAR` en el log), se vinculan al pedido más reciente (48 h), se clasifican por categoría y suman las fotos que mande el cliente.
 * Local abierto: ticket + derivación a una persona. Cerrado: ticket sin derivar y aviso de cuándo lo contactan.
 * El aviso al local (mail) lo manda la app: el bot la llama por `/api/internal/bot/reclamo` firmado.
 */
import { categorizarReclamo, CONSULTA_PREFIX, faltaDetalle } from "../../../../src/lib/reclamos/categoria.ts";
import type { OrdersClient } from "../orders/client.ts";
import type { BotConversation, BotRepo, ComplaintTicket, OrderInfo } from "../repo/types.ts";

export const RECENT_ORDER_MS = 48 * 60 * 60 * 1000;
const AR_OFFSET_MS = 3 * 60 * 60 * 1000;
const DAY_MS = 86_400_000;

export interface ComplaintDeps {
  repo: BotRepo;
  orders?: OrdersClient;
  /** Descarga la foto de Meta y la guarda en R2; devuelve la clave o null. Sin él las fotos no se guardan. */
  storePhoto?: (ticketId: string, mediaId: string) => Promise<string | null>;
  log: (message: string, detail?: unknown) => void;
  /** Esperas entre los reintentos del registro del reclamo (ms); hay un reintento por cada valor. Por defecto `COMPLAINT_RETRY_DELAYS_MS`. */
  complaintRetryDelaysMs?: readonly number[];
}

export interface TurnImage {
  wamid: string;
  mediaId: string;
}

export const orderCode = (id: string): string => `#${id.slice(0, 8).toUpperCase()}`;

/** "de hoy" / "de ayer" / "del 12/11" según el día de Buenos Aires. */
export function orderDayLabel(createdAt: Date, now: Date): string {
  const day = (d: Date) => Math.floor((d.getTime() - AR_OFFSET_MS) / DAY_MS);
  const diff = day(now) - day(createdAt);
  if (diff <= 0) return "de hoy";
  if (diff === 1) return "de ayer";
  const local = new Date(createdAt.getTime() - AR_OFFSET_MS);
  return `del ${local.getUTCDate()}/${local.getUTCMonth() + 1}`;
}

/** abierto: deriva a una persona; cerrado: lo contactan al abrir; entrenamiento: no deriva, el local lo revisa. */
export type ComplaintMode = "abierto" | "cerrado" | "entrenamiento";

export interface ReplyParts {
  numero: number;
  mode: ComplaintMode;
  openAt: string;
  order: { code: string; day: string } | null;
  askDetail: boolean;
  askPhoto: boolean;
}

/** Mensaje al registrar un reclamo nuevo. */
export function complaintReply(p: ReplyParts): string {
  const lines = ["Perdón por el mal momento 🙏"];
  if (p.askDetail) lines.push("Contame brevemente qué pasó.");
  if (p.order) lines.push(`¿Es por tu pedido ${p.order.code} ${p.order.day}?`);
  if (p.askPhoto) lines.push("Si podés, mandame una foto del pedido así lo vemos.");
  lines.push(closingLine(p.mode, p.numero, p.openAt));
  return lines.join("\n");
}

function closingLine(mode: ComplaintMode, numero: number, openAt: string): string {
  if (mode === "entrenamiento") return `Ya lo registramos (reclamo #${numero}). El local lo revisa y te escribimos por acá.`;
  if (mode === "abierto") return `Ya lo registramos (reclamo #${numero}). Te escribe alguien del local.`;
  return `Lo registramos (reclamo #${numero}). Te contactamos cuando abramos a las ${openAt}.`;
}

/** Prefijo del motivo de un ticket que es una consulta del local sin respuesta (no un reclamo): la app y el panel lo leen con `esConsulta`. */
export { CONSULTA_PREFIX };

/** Aviso al cliente cuando el bot no tiene la respuesta: se consulta con el local (sin "reclamo" ni número: no es un reclamo). */
export function consultaReply(mode: ComplaintMode, openAt: string): string {
  if (mode === "abierto") return "Dejame consultarlo con el local y te confirmo 🙏 Ya les avisé: te escribe alguien del local.";
  if (mode === "entrenamiento") return "Lo consulto con el local y te escribimos por acá apenas tengamos la respuesta.";
  return `Lo consulto con el local y te respondemos cuando abramos, a las ${openAt}.`;
}

/** Mensaje cuando el cliente suma información o fotos a un reclamo que ya estaba abierto. */
export function complaintUpdateReply(numero: number, mode: ComplaintMode, openAt: string, onlyPhotos: boolean): string {
  const head = onlyPhotos ? `¡Gracias por la foto! La sumé al reclamo #${numero}.` : `Gracias, lo sumé a tu reclamo #${numero}.`;
  if (mode === "entrenamiento") return `${head} El local lo revisa y te escribimos por acá.`;
  return mode === "abierto" ? `${head} Te escribe alguien del local.` : `${head} Te contactamos cuando abramos a las ${openAt}.`;
}

/**
 * ¿El último mensaje del bot es el AVISO de un reclamo? (el cliente está contestando sobre su reclamo).
 * Los acuses «lo sumé a tu reclamo #N» / «la sumé al reclamo #N» NO cuentan: si contaran, cada acuse haría que el
 * mensaje siguiente también se sume al reclamo y el cliente quedaría atrapado (no podría volver a pedir).
 */
export const isComplaintReply = (body: string | null | undefined): boolean =>
  !!body && /\breclamo #\d+/.test(body) && !/\b(?:lo|la)\s+sum[eé](?![a-záéíóúñ])/i.test(body);

// \b no sirve con tildes (llegó, frío): se delimita con lookarounds sobre letras Unicode.
const word = (src: string): RegExp => new RegExp(String.raw`(?<!\p{L})(?:${src})(?!\p{L})`, "iu");

const ORDER_VERB = word("quiero|quisiera|quer[ií]a|dame|damelo|mandame|pasame|necesito|pido|pedir");
const ORDER_THING = word(String.raw`\d|una?|unos|unas|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|media|medio|docena|pizzas?|empanadas?|napo|muzza|muzzarella|promo|combo|pedido`);
// Ante la duda gana el reclamo: la lista es amplia a propósito.
const COMPLAINT_WORD = word(
  String.raw`lleg[óo]|llegaron|falt[óo]|faltaron|faltan|fr[ií][oa]s?|tarde|tardaron|tard[óo]|mal|mala|malo|reclamo|queja|devuelv\p{L}*|devoluci\p{L}*|reembols\p{L}*|plata|cobr\p{L}*|dinero|cruda?|quemad[oa]s?|equivocad[oa]s?|error|vino|vinieron|trajeron|sin|helad\p{L}*|caliente|incomible|pelo|estaba|estaban|no\s+(?:lleg|vin)\p{L}*`,
);
const PAST_OR_NEGATION = new RegExp(String.raw`(?<!\p{L})(?:no|ni|nunca|tampoco|me\s+(?:lleg|trajo)\p{L}*|\p{L}{3,}(?:aron|ieron|aba|aban|ía|ían))(?!\p{L})`, "iu");
const PRODUCT_WORD = String.raw`pizzas?|muz+arel\p{L}*|moz+arel\p{L}*|muzza\p{L}*|napo\p{L}*|fugazz\p{L}*|fain[aá]|empanadas?|calzone|hamburguesas?|papas|cervezas?|gaseosas?|coca|bebidas?|promo|combo|jam[oó]n|especial|grandes?`;
// «2 muzzas», «una napo para Juramento 1500»: cantidad + producto, sin verbo.
const QUANTITY_PRODUCT = word(String.raw`(?:\d+|un[oa]?|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|media|medio|docena)\s+(?:de\s+)?(?:[\p{L}\d]+\s+){0,2}?(?:${PRODUCT_WORD})`);
const DELIVERY_ADDRESS = new RegExp(String.raw`(?<!\p{L})(?:para|en|a)\s+(?:\p{L}[\p{L}.]*\s+){1,4}\d{1,5}(?!\d)`, "iu");
const SHORT_MESSAGE_WORDS = 6;
// «quiero pedir» pelado gana sobre una palabra de queja («quiero pedir, me cobraron mal»), salvo si pide plata, cambio o explicaciones.
const BARE_ORDER = word(String.raw`(?:quiero|quisiera|quer[ií]a|voy a|vamos a)\s+pedir`);
const ASKS_FOR_REDRESS = word(String.raw`pedir\s+que|reembols\p{L}*|devoluci\p{L}*|devuelv\p{L}*|dinero|plata|explicaci\p{L}*|cambio|disculp\p{L}*|perd[oó]n`);
const FORMAL_ORDER = word(String.raw`(?:quiero|quisiera|quer[ií]a|haceme|hago|hacer|armame)\s+(?:hacer\s+)?un\s+pedido|pedido\s+nuevo|nuevo\s+pedido|pido\s+(?:\d|una?|dos|tres|media|medio|docena)`);

const looksLikeBareQuantityOrder = (text: string): boolean => {
  if (PAST_OR_NEGATION.test(text) || !QUANTITY_PRODUCT.test(text)) return false;
  return text.trim().split(/\s+/).length <= SHORT_MESSAGE_WORDS || DELIVERY_ADDRESS.test(text);
};

/** ¿Es un pedido nuevo y no la respuesta al reclamo? Con un reclamo abierto no se lo traga el seguimiento del reclamo. Ante la duda, es reclamo. */
export const looksLikeNewOrder = (raw: string): boolean => {
  // «[audio]» lo antepone el turno a cada transcripción, en cualquier posición de la ráfaga.
  const text = raw.replace(/\[audio\]\s*/gi, "");
  if (BARE_ORDER.test(text)) return !ASKS_FOR_REDRESS.test(text);
  if (COMPLAINT_WORD.test(text)) return false;
  return FORMAL_ORDER.test(text) || (ORDER_VERB.test(text) && ORDER_THING.test(text)) || looksLikeBareQuantityOrder(text);
};

/** Saca las marcas de foto del texto combinado del turno. */
export const withoutPhotoMarks = (text: string): string => text.replace(/^\[foto\]\s*/gm, "").trim();

async function recentOrder(repo: BotRepo, clientId: string | null, now: Date): Promise<OrderInfo | null> {
  if (!clientId) return null;
  const order = await repo.latestOrder(clientId).catch(() => null);
  return order && now.getTime() - order.createdAt.getTime() <= RECENT_ORDER_MS ? order : null;
}

/** Guarda las fotos del turno en el reclamo. Una que falla no corta el resto ni el reclamo. */
export async function attachPhotos(deps: ComplaintDeps, ticket: ComplaintTicket, images: readonly TurnImage[]): Promise<number> {
  if (!deps.storePhoto || !deps.repo.addComplaintPhoto || images.length === 0) return 0;
  let saved = 0;
  for (const image of images) {
    try {
      const key = await deps.storePhoto(ticket.id, image.mediaId);
      if (!key) continue;
      await deps.repo.addComplaintPhoto(ticket.id, key);
      saved += 1;
    } catch (error: unknown) {
      deps.log("[whatsapp-bot] no se pudo guardar la foto del reclamo", { ticket: ticket.id, error: error instanceof Error ? error.message : "error" });
    }
  }
  return saved;
}

/**
 * Avisa a la app que el reclamo es nuevo o cambió: la app manda el mail al local (una sola vez) y le pide al agente
 * de reclamos una sugerencia nueva. Si el ticket es una consulta sin respuesta (motivo con CONSULTA_PREFIX), la app la
 * detecta por el motivo guardado: manda el mail de «consulta pendiente» y no pide sugerencia ni compensación.
 * Si falla, el ticket queda igual y la sugerencia (solo reclamos) se pide desde el panel.
 */
export async function pingApp(deps: ComplaintDeps, conversationId: string, ticketId: string, inboundWamid: string | undefined): Promise<void> {
  if (!inboundWamid || !deps.orders?.reclamo) return;
  const sent = await deps.orders.reclamo({ conversationId, inboundWamid, reclamoId: ticketId }).catch(() => null);
  if (!sent?.ok) deps.log("[whatsapp-bot] no se pudo avisar el reclamo a la app", { ticket: ticketId, code: sent && !sent.ok ? sent.code : "error" });
}

export interface Registered {
  ticket: ComplaintTicket;
  text: string;
}

/**
 * Registra (o actualiza) el reclamo de la conversación y arma la respuesta. null si el repo no soporta reclamos.
 * Un reclamo NUEVO dispara el aviso al local por la app (si falla queda en el panel igual).
 */
export async function registerComplaint(
  deps: ComplaintDeps,
  conversation: BotConversation,
  input: { text: string; images: readonly TurnImage[]; inboundWamid: string | undefined; mode: ComplaintMode; openAt: string; kind?: "reclamo" | "consulta" },
  now: Date = new Date(),
): Promise<Registered | null> {
  if (!deps.repo.createComplaint) return null;
  // Una consulta sin respuesta usa el mismo ticket (el local la ve y la contesta desde el panel), pero con otro motivo, sin pedido vinculado y con otro aviso.
  const consulta = input.kind === "consulta";
  const before = (await deps.repo.openComplaint?.(conversation.id).catch(() => null)) ?? null;
  const order = consulta || before?.orderId ? null : await recentOrder(deps.repo, conversation.clientId, now);
  const clean = withoutPhotoMarks(input.text);
  const ticket = await deps.repo.createComplaint({
    conversationId: conversation.id,
    phone: conversation.phone,
    clientId: conversation.clientId,
    motivo: consulta ? `${CONSULTA_PREFIX}${clean}` : clean || "Foto del pedido",
    categoria: consulta ? "otro" : categorizarReclamo(clean),
    orderId: order?.id ?? null,
  });
  if (!ticket) return null;
  const photos = await attachPhotos(deps, ticket, input.images);

  await pingApp(deps, conversation.id, ticket.id, input.inboundWamid);

  const text = consulta
    ? consultaReply(input.mode, input.openAt)
    : ticket.created
    ? complaintReply({
        numero: ticket.numero,
        mode: input.mode,
        openAt: input.openAt,
        order: order ? { code: orderCode(order.id), day: orderDayLabel(order.createdAt, now) } : null,
        askDetail: faltaDetalle(clean),
        askPhoto: ticket.fotos + photos === 0,
      })
    : complaintUpdateReply(ticket.numero, input.mode, input.openAt, clean.length === 0 && photos > 0);
  return { ticket, text };
}

/** Esperas (ms) antes de cada reintento del registro: 1 intento + 2 reintentos. */
export const COMPLAINT_RETRY_DELAYS_MS: readonly number[] = [300, 900];

type ComplaintInputArgs = Parameters<typeof registerComplaint>[2];

/**
 * Registra el reclamo con reintentos: si `registerComplaint` falla (devuelve null o lanza) se repite tras una espera corta.
 * Si el repo no soporta reclamos devuelve null sin reintentar. Si tras el último reintento sigue fallando, deja
 * un registro `RECLAMO SIN REGISTRAR` en el log del Worker (observabilidad activa; el mensaje del cliente ya está guardado en la conversación)
 * y devuelve null: quien llama sigue derivando, pero sin ticket.
 */
export async function registerComplaintWithRetry(
  deps: ComplaintDeps,
  conversation: BotConversation,
  input: ComplaintInputArgs,
): Promise<Registered | null> {
  if (!deps.repo.createComplaint) return null;
  const delays = deps.complaintRetryDelaysMs ?? COMPLAINT_RETRY_DELAYS_MS;
  let lastError = "sin ticket";
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, delays[attempt - 1]));
    try {
      const done = await registerComplaint(deps, conversation, input);
      if (done) return done;
    } catch (error: unknown) {
      lastError = error instanceof Error ? error.message : "error";
    }
  }
  deps.log("[whatsapp-bot] RECLAMO SIN REGISTRAR: no hay ticket, el caso sigue derivándose", {
    conversation: conversation.id,
    kind: input.kind ?? "reclamo",
    inboundWamid: input.inboundWamid ?? null,
    attempts: delays.length + 1,
    error: lastError,
  });
  return null;
}
