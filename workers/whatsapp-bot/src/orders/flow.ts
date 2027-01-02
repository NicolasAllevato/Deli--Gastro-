/**
 * Flujo de pedidos del turno. Plantillas fijas, compuertas y manejo de errores del servidor.
 * Lo que ve el cliente (resumen, link de pago, errores) sale de estas plantillas y de los datos del servidor,
 * nunca de texto libre del modelo. Las compuertas viven acá, no en el prompt.
 */
import { splitAddressExtra } from "../../../../src/lib/address-extra.ts";
import { describeScheduleInline } from "../../../../src/lib/agent/hours.ts";
import { DEFAULT_LOCAL_ADDRESS } from "../../../../src/lib/fulfillment.ts";
import { NO_METHODS_MESSAGE } from "../../../../src/lib/payments/methods.ts";
import { REWARDS } from "../../../../src/lib/rewards-catalog.ts";
import { normalizeInbound, trustedPaymentUrl } from "../guardrails.ts";
import { cleanOrderName } from "../bot/customer-name.ts";
import { stripLinks } from "../repo/short-address.ts";
import type { BotConversation, BotRepo, MenuItem } from "../repo/types.ts";
import type { OrderFailure, OrderResponse, OrdersClient } from "./client.ts";
import { checkQuoteAgainstText } from "./quote-check.ts";
import { arSenderTail } from "../../../../src/lib/clients/link-code.ts";
import { parseSiteOrder, type SiteOrder } from "./site-order.ts";
import { screenInbound } from "./site-screen.ts";
import { SITE_ASK_MARKER, SITE_MISSING_MARKER, SITE_REPEAT_MARKER } from "./site-reply.ts";

export const QUOTE_MARKER = "Resumen de tu pedido";
export const CANCEL_MARKER = "¿Confirmás que querés cancelar tu pedido?";
/** Fallo transitorio de confirm/cancel: la plantilla dice qué operación se reintenta con un SÍ. */
export const RETRY_MARKER = "Tuve un problema al ";
export const RETRY_CONFIRM = `${RETRY_MARKER}confirmar tu pedido.`;
export const RETRY_CANCEL = `${RETRY_MARKER}cancelar tu pedido.`;
const RETRY_SUFFIX = "Respondé SÍ para reintentar.";
export const CANCEL_PROMPT = `${CANCEL_MARKER}\nRespondé SÍ para cancelarlo. Si no, seguimos como estaba. Tranqui, lo resolvemos 🙏`;

/** La respuesta tiene que EMPEZAR con una de estas (después de normalizar). "ok", "listo" o "de acuerdo" solos no alcanzan. */
const AFFIRMATION_STARTS: ReadonlySet<string> = new Set(["si", "sii", "siii", "sip", "dale", "confirmo"]);
/** Relleno que puede acompañar a la afirmación sin cambiar su sentido. Cualquier otra palabra ("no", "pero", "sin", "agregá") la anula. */
const AFFIRMATION_FILLER: ReadonlySet<string> = new Set([
  "si", "sii", "sip", "dale", "confirmo", "porfa", "porfis", "por", "favor", "gracias", "todo", "bien", "perfecto", "genial",
  "joya", "de", "una", "el", "la", "lo", "pedido", "eso", "va", "nomas", "che", "claro", "obvio", "re", "buenisimo",
]);
/** Palabras propias de cada operación: confirmar no acepta "cancelá" y cancelar no acepta "confirmo/pagar". */
const OP_WORDS: Record<"confirm" | "cancel", ReadonlySet<string>> = {
  confirm: new Set(["confirmar", "confirmalo", "adelante", "avanza", "avanzamos", "pagar", "pago", "correcto", "efectivo", "mercado", "mp", "con", "en"]),
  cancel: new Set(["cancela", "cancelalo", "cancelar", "cancelo", "cancelado", "anula", "anulalo", "anular", "seguro"]),
};
const MAX_AFFIRMATION_WORDS = 8;
/** Largo máximo de un SÍ con frase o pregunta al final ("SÍ! 😊 ¿Me mandás el link?"). */
const MAX_AFFIRMATION_CHARS = 200;

/**
 * Palabras que, después del SÍ, indican un cambio o una duda: el mensaje deja de ser una confirmación limpia
 * ("si, agregá una coca", "sí pero sin cebolla", "sí, mejor mañana"). Exactas o por prefijo.
 */
const CHANGE_WORDS: ReadonlySet<string> = new Set([
  "no", "pero", "sin", "otra", "otro", "otras", "otros", "mas", "ademas", "tambien", "mejor", "despues", "todavia", "vez",
  "pedir", "pido", "pedime", "pedimos", "pediria", "espera", "esperate", "espere", "aguanta", "aguarda", "manana",
]);
/** Para cancelar alcanza con que no dude ni pida otra cosa ("SÍ, CANCELÁ YA, NO QUIERO ESPERAR MÁS" sigue siendo SÍ). */
const CANCEL_DOUBTS: ReadonlySet<string> = new Set([
  "pero", "mejor", "todavia", "despues", "espera", "esperate", "espere", "aguanta", "aguarda", "pedir", "pido", "pedime", "otra", "otro",
]);
const CHANGE_PREFIXES: readonly string[] =["agreg", "cambi", "sacal", "saca", "saque", "quit", "sumal", "suma"];
/** Palabras propias de la OTRA operación (confirmar no acepta "cancelá" y al revés). */
const OTHER_OP_PREFIXES: Record<"confirm" | "cancel", readonly string[]> = {
  confirm: ["cancel", "anul"],
  cancel: ["confirm", "pag"],
};

const hasPrefix = (word: string, prefixes: readonly string[]): boolean => prefixes.some((p) => word.startsWith(p));

/** Cancelar con un "no quiero esperar" sigue siendo SÍ; "no lo canceles" o "no sé" no. */
function negatesCancel(words: readonly string[]): boolean {
  return words.some((w, i) => w === "no" && /^(cancel|anul|lo|la|se|quiero$|estoy)/.test(words[i + 1] ?? "") &&
    !(words[i + 1] === "quiero" && /^(esper|perder)/.test(words[i + 2] ?? "")));
}

function restIsClean(rest: readonly string[], op: "confirm" | "cancel" | null): boolean {
  // "SÍ, confirmo que quiero cancelar": confirmar la cancelación sigue siendo cancelar.
  const namesOwnOp = op !== null && rest.some((w) => hasPrefix(w, op === "cancel" ? ["cancel", "anul"] : ["confirm", "pag"]));
  const other = namesOwnOp ? [] : op ? OTHER_OP_PREFIXES[op] : [...OTHER_OP_PREFIXES.confirm, ...OTHER_OP_PREFIXES.cancel];
  for (const w of rest) {
    // Números (cantidades, direcciones) o pedir otra cosa: es un pedido nuevo, no un SÍ al resumen.
    if (/\d/.test(w) || hasPrefix(w, other) || hasPrefix(w, CHANGE_PREFIXES)) return false;
    if (op === "cancel" ? CANCEL_DOUBTS.has(w) : CHANGE_WORDS.has(w)) return false;
  }
  return op !== "cancel" || !negatesCancel(rest);
}

/** Textos de plantilla: el modelo nunca puede mandar un mensaje que los contenga (el cuerpo guardado es la única "marca"). */
export const POINTS_MARKER = "Tus puntos:";
export const TEMPLATE_MARKERS: readonly string[] = [
  QUOTE_MARKER, CANCEL_MARKER, RETRY_MARKER, "Respondé SÍ para", "¿Cómo vas a pagar: efectivo o Mercado Pago?", "puntos con esta compra", "pedido sin confirmar",
  SITE_ASK_MARKER, SITE_REPEAT_MARKER, SITE_MISSING_MARKER, "Respondé RETIRO y armo",
];

/**
 * Un saldo PERSONAL que solo puede dar `get_points`: «Tenés 230 puntos», «tu saldo es de 230 puntos», «Tus puntos: 230».
 * Las reglas del programa («tenés que juntar 100 puntos», «acumulás 10 puntos por pedido», «tenés 2 puntos extra») pasan.
 */
const POINTS_BALANCE_CLAIM = /\b(?:tenes|tienes|acumulaste|sumaste|juntaste|te quedan?)\s+(?:(?:ahora|hoy|actualmente|en total|un total de)\s+)?\d[\d.]*\s*puntos\b(?!\s+(?:extra|por|cada|mas|adicionales))|\btu saldo (?:de puntos )?(?:actual )?es(?: de)?\s+\d|\btus puntos:/;

export function claimsPointsBalance(draft: string): boolean {
  return POINTS_BALANCE_CLAIM.test(foldText(draft));
}

const foldText = (text: string): string => text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

/** true si un texto libre del modelo imita una plantilla (resumen, pregunta de cancelar, reintento). */
export function imitatesTemplate(draft: string): boolean {
  const folded = foldText(draft);
  return TEMPLATE_MARKERS.some((m) => folded.includes(foldText(m)));
}

/**
 * Afirmaciones de estado que solo puede dar el sistema (plantilla de pago o `order_status`): confirmado, pagado,
 * en camino, en preparación... Un texto libre del modelo que las diga se descarta (`draftIssue` «state») y se responde con el estado real del servidor.
 */
const ORDER_STATE_CLAIMS: readonly RegExp[] = [
  /\b(tu|el|su) pedido\b.{0,40}\b(confirmad[oa]|pagad[oa]|en camino|en proceso|en preparacion|despachad[oa]|saliendo|listo para (salir|enviar))/,
  /\bpedido (esta |quedo |fue |ya esta )?(confirmado|pagado|en camino|en proceso|en preparacion)/,
  /\b(ya (casi )?(te )?llega|ya (sale|salio|esta saliendo))\b/,
  /\b(tu|el|su) pedido\b.{0,30}\b(estara listo|esta recibido|llega en|sale en)/,
  /\bpago (fue |esta |quedo )?(acreditado|recibido|aprobado|confirmado)/,
];

export const PRICE_SAFE_REPLY =
  "Perdón, para no pasarte un precio equivocado: decime qué te gustaría y te armo el resumen con el total exacto.";

/** true si el texto libre del modelo afirma un estado del pedido que solo puede informar el sistema. */
export function claimsOrderState(draft: string): boolean {
  const folded = foldText(draft).replace(/\s+/g, " ");
  return ORDER_STATE_CLAIMS.some((re) => re.test(folded));
}

/** Montos en pesos escritos en un texto ("$3.500", "$ 12,500", "$350"). Ignora centavos. */
export function extractPrices(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/\$\s?(\d{1,3}(?:[.,]\d{3})+|\d+)(?:[.,]\d{1,2}(?!\d))?/g)) {
    out.push(Number(m[1].replace(/[.,]/g, "")));
  }
  return out;
}

const MAX_QTY_MULTIPLE = 20;

/**
 * Precios que el texto libre del modelo puede mencionar: los del menú y las zonas, y hasta 20 unidades de un producto
 * ("2 empanadas $3.600"). Devuelve los montos que no coinciden con ninguno (vacío = OK).
 */
export function unknownPrices(text: string, allowed: readonly number[]): number[] {
  const valid = new Set<number>();
  for (const p of allowed) {
    if (!Number.isFinite(p) || p <= 0) continue;
    for (let k = 1; k <= MAX_QTY_MULTIPLE; k++) valid.add(Math.round(p * k));
  }
  return extractPrices(text).filter((n) => !valid.has(n));
}

/** true si el modelo, con texto libre, le pregunta al cliente si confirma la cancelación. */
export function asksCancelConfirmation(draft: string): boolean {
  const folded = foldText(draft).replace(/\s+/g, " ");
  return /\b(confirm\w*|segur[oa]\w*)\b.{0,40}\bcancel\w*/.test(folded) && /\?/.test(draft);
}

/** Qué operación habilita un SÍ según el último mensaje del bot (null = ninguna). */
export function pendingOperation(lastBot: string | null): "confirm" | "cancel" | "pay" | null {
  if (!lastBot) return null;
  // Resumen sin forma de pago (o la repregunta): primero se elige cómo paga. Solo el resumen final habilita confirmar.
  if (lastBot.startsWith(PAYMENT_QUESTION)) return "pay";
  if (lastBot.startsWith(QUOTE_MARKER)) return chosenPayment(lastBot) ? "confirm" : "pay";
  if (lastBot.startsWith(RETRY_CONFIRM)) return "confirm";
  if (lastBot.startsWith(CANCEL_MARKER) || lastBot.startsWith(RETRY_CANCEL)) return "cancel";
  return null;
}
/** Texto libre del modelo que solo le pide al cliente que responda SÍ al resumen (no cambia nada del pedido). */
const ASKS_FOR_YES = /\bsi\b[^\n]{0,60}\bresumen\b|\bresumen\b[^\n]{0,60}\bsi\b/;

/** Mensajes del bot que cierran el hilo del pedido: después de ellos ya no hay resumen pendiente. */
const THREAD_ENDS = /^(Para armar tu pedido necesito que elijas|No te entendí\. Probemos de a una|Sobre tu pedido: |No pude armar tu pedido|No logro entender bien cómo seguir|¡Listo! Tu pedido quedó confirmado|¡Listo! Para confirmar|Listo, (cancelamos|ya cancelamos|dejamos)|Tu pedido ya está cancelado|No encontré un pedido en curso|Ese resumen ya no está vigente|No pude armar el resumen|No pude aplicar el canje|Para (sumar y )?canjear puntos necesitás|Decime qué querés pedir y la dirección|Ya te está atendiendo una persona)/;

/** Cuántos mensajes del bot se miran hacia atrás buscando el resumen pendiente (no hay hora en el historial). */
export const THREAD_WINDOW = 8;

export interface PendingThread {
  /** Último mensaje de sistema que habilita algo (resumen, resumen final, pregunta de cancelar); null = no hay. */
  decisive: string | null;
  /** Respuestas de otro tema (carta, horario, "no entendí", recordatorios) que hubo después de él. */
  sideReplies: number;
}

/**
 * Hilo del pedido: el resumen (o la pregunta de cancelar) más reciente, salteando las respuestas de otro tema
 * (menú, horario, saludo, "no entendí", recordatorio). Un mensaje que cierra el pedido (confirmación, link de pago,
 * cancelación, "empezá de nuevo") corta la búsqueda: ya no hay nada pendiente. Mira los últimos `THREAD_WINDOW`.
 * Un texto libre que solo pide "respondé SÍ al resumen" no cuenta como otro tema (el SÍ que sigue confirma).
 */
export function pendingThread(outNewestFirst: readonly string[]): PendingThread {
  let sideReplies = 0;
  for (const body of outNewestFirst.slice(0, THREAD_WINDOW)) {
    if (pendingOperation(body) !== null) return { decisive: body, sideReplies };
    if (THREAD_ENDS.test(body) || body.includes("Respondé RETIRO y armo")) return { decisive: null, sideReplies: 0 };
    if (!ASKS_FOR_YES.test(foldText(body))) sideReplies++;
  }
  return { decisive: null, sideReplies: 0 };
}

/** Minúsculas, sin tildes ni puntuación, espacios colapsados. */
export function normalizeAnswer(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Cláusulas del mensaje (separadas por puntuación) y si la primera termina en pregunta. Los emojis se ignoran. */
function clauses(text: string): { parts: string[][]; firstIsQuestion: boolean } {
  const raw = text.split(/([.,;:!?¡¿\n]+)/);
  const parts: string[][] = [];
  let firstIsQuestion = false;
  for (let i = 0; i < raw.length; i += 2) {
    const words = normalizeAnswer(raw[i]).split(" ").filter(Boolean);
    if (words.length === 0) continue;
    if (parts.length === 0) firstIsQuestion = /\?/.test(raw[i + 1] ?? "") || /¿\s*$/.test(raw[i - 1] ?? "");
    parts.push(words);
  }
  return { parts, firstIsQuestion };
}

/**
 * Afirmación: la primera cláusula es un SÍ limpio (SÍ/dale/confirmo + relleno permitido para esa operación) y lo que
 * sigue no pide cambios ni niega ("SÍ! 😊 ¿Me mandás el link?", "Sí, confirmo el pedido! ¿Cuánto tardan?",
 * "SÍ, CANCELA TODO."). Nunca cuentan: un SÍ preguntado ("sí?", "¿dale?"), un SÍ con cambios ("si, agregá una coca",
 * "si pero sin cebolla"), negaciones ("si no", "no sé") ni palabras de la otra operación. `op` null = solo relleno común.
 */
export function isAffirmation(text: string, op: "confirm" | "cancel" | null = null): boolean {
  if (text.length > MAX_AFFIRMATION_CHARS || /^\s*¿/.test(text)) return false;
  const { parts, firstIsQuestion } = clauses(text);
  const [first, ...others] = parts;
  if (!first || firstIsQuestion || first.length > MAX_AFFIRMATION_WORDS || !AFFIRMATION_STARTS.has(first[0])) return false;
  const extra = op ? OP_WORDS[op] : null;
  if (!first.slice(1).every((w) => AFFIRMATION_FILLER.has(w) || (extra?.has(w) ?? false))) return false;
  return restIsClean(others.flat(), op);
}

/** El mensaje trae además una pregunta ("¿cuánto tardan?"): la respuesta fija la contesta al final. */
export function trailingQuestion(text: string): "demora" | "pago" | "otra" | null {
  if (!/[?¿]/.test(text) && !/\b(cuando|cuanto|como|donde)\b/.test(normalizeAnswer(text))) return null;
  const n = normalizeAnswer(text);
  if (/\b(tard|demor|cuando (me )?(lo )?(llega|traen|mandan)|llega)/.test(n)) return "demora";
  if (/\b(link|pag|mercado ?pago|tarjeta)/.test(n)) return "pago";
  return "otra";
}

/** "Ya pagué", "hice el pago": siempre es una consulta de estado del pedido. */
export function saysPaid(text: string): boolean {
  return /\b(ya )?(pague|pagamos|hice el pago|realice el pago|transferi)\b|\bya (lo )?pag|\b(ya |se )acredit/.test(normalizeAnswer(text));
}

/**
 * Mensaje de cierre o de "avisame cuando salga" (gracias, genial, espero que llegue, me avisan...). Sin pedidos ni
 * cambios ni preguntas por el estado puntual: se contesta con calidez desde una plantilla, sin afirmar estados.
 */
export function isClosingMessage(text: string): boolean {
  const n = normalizeAnswer(text);
  if (!n || n.split(" ").length > 30) return false;
  if (/\b(cambi|cancel|agreg|direcci|quiero|pedir|cuanto|tarda|demora|ya sali|donde esta|no lleg)/.test(n)) return false;
  return /^(gracias|genial|perfecto|dale|ok|buenisimo|joya|barbaro|de una|listo|uh|ay|bueno)\b|\b(me avisan|avisen|avisame|avisenme|me avisas|me podes avisar|pueden avisarme|espero (que |q )?llegue|estare atent|estoy atent|que llegue|gracias)\b/.test(n);
}

/** Texto libre que promete hacer algo después ("un momento", "voy a intentar de nuevo"): nunca llega, se reintenta. */
export function promisesLater(draft: string): boolean {
  const f = foldText(draft).replace(/\s+/g, " ");
  return /\bun (momento|segundo|minuto)\b|\b(dame|aguarda(me)?|espera(me)?) un\b|\bvoy a (intentar|volver a|verificar|revisar|cotizar|enviar|mandar|chequear|consultar|confirmar|pasar|derivar|pedir ayuda)|\bya te (lo |la )?(mando|envio|paso el link)/.test(f);
}

export const money = (n: number): string => `$${Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;
const oneLine = (text: string, max: number): string => text.replace(/\s+/g, " ").trim().slice(0, max);
/** Nombre de opción para el cliente: sin el sufijo técnico de Fudo «($0)» («Seven Up ($0)» → «Seven Up»). */
export const cleanOptionName = (name: string): string => name.replace(/\s*\(\$\s*\d+\)/g, "").trim();

/** Rechazo del servidor por las opciones elegidas de una línea (gustos, bebidas de una promo): texto técnico, nunca para el cliente. */
export function isOptionError(error: string): boolean {
  return /^Una opción elegida no corresponde|no lleva opciones a elegir|cantidades de las opciones|^Para «[^»]+» (elegí|podés elegir)|^(Faltan|Sobran) gustos/.test(error);
}

/**
 * Pregunta en una línea armada en código con las opciones que lista el rechazo («Opciones válidas: A, B.», «elegí 2 de «grupo»: A, B.»).
 * Sin lista legible, una pregunta genérica sin texto técnico.
 */
export function optionQuestion(error: string): string {
  const product = /«([^»]+)»/.exec(error)?.[1];
  const listed = /(?:Opciones válidas|Gustos|»): ([^]*?)\.?$/.exec(error.replace(/\s+/g, " ").trim())?.[1];
  const names = (listed ?? "").split(",").map((n) => cleanOptionName(n.replace(/…$/, ""))).filter(Boolean);
  const what = product ? ` para «${oneLine(product.split(",")[0] ?? product, 60)}»` : "";
  const picks = /elegí (\d+)/.exec(error)?.[1] ?? /hasta (\d+)/.exec(error)?.[1];
  const head = picks ? `¿Cuáles ${picks} querés${what}?` : `¿Qué opciones querés${what}?`;
  return names.length > 0 ? `${head} ${names.join(", ")}.` : head;
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

/** Plantilla fija del resumen desde los datos del servidor; null si la respuesta no tiene la forma esperada. */
export function renderQuoteSummary(
  data: Record<string, unknown>, typedAddress?: string, pickupMinutes?: number | null, localAddress: string = DEFAULT_LOCAL_ADDRESS, notAvailable: readonly string[] = [],
): string | null {
  const { lines, subtotal, delivery_fee: fee, total, resolved_address: address, points, credit_applied: credit, free_zone_available: freeZone } = data;
  const pickup = data.fulfillment === "pickup";
  if (!Array.isArray(lines) || lines.length === 0 || !isNum(subtotal) || !isNum(fee) || !isNum(total) || (!pickup && typeof address !== "string")) return null;
  const rows: string[] = [];
  for (const line of lines as Record<string, unknown>[]) {
    if (typeof line?.name !== "string" || !isNum(line.qty) || !isNum(line.price)) return null;
    rows.push(`• ${line.qty} x ${oneLine(line.name, 80)} — ${money(line.qty * line.price)}`);
    // Gustos o bebidas elegidas (por unidad): una línea de detalle, solo si la línea las lleva.
    const opts = Array.isArray(line.options)
      ? (line.options as Record<string, unknown>[]).filter((o) => typeof o?.name === "string" && isNum(o.qty) && o.qty > 0)
      : [];
    if (opts.length > 0) rows.push(`   ${opts.map((o) => `${o.qty} ${oneLine(cleanOptionName(String(o.name)), 40)}`).join(", ")}`);
  }
  // Retiro: sin envío ni dirección; dice dónde se retira y, si hay estimación, cuánto tarda.
  if (pickup) {
    return [
      `${QUOTE_MARKER}:`,
      "",
      ...rows,
      "",
      `Subtotal: ${money(subtotal)}`,
      ...rewardLine(data.reward),
      ...creditLine(credit),
      `*Total: ${money(total)}*`,
      ...pointsLine(points),
      "",
      pickupLine(localAddress),
      ...scheduledLine(data.scheduled_text),
      ...(pickupMinutes && !data.scheduled_text ? [`Demora estimada: unos ${pickupMinutes} minutos.`] : []),
      ...notAvailableLine(notAvailable),
      ...noteLine(data.notes),
      "",
      total === 0 && (amountOf(credit) > 0 || rewardDiscount(data.reward) > 0) ? coveredPrompt(amountOf(credit), rewardDiscount(data.reward)) : PAYMENT_QUESTION,
    ].join("\n");
  }
  // Por renglones y con aire: productos, montos, dirección corta y la pregunta de pago.
  return [
    `${QUOTE_MARKER}:`,
    "",
    ...rows,
    "",
    `Subtotal: ${money(subtotal)}`,
    `Envío: ${money(fee)}`,
    ...rewardLine(data.reward),
    ...creditLine(credit),
    `*Total: ${money(total)}*`,
    ...pointsLine(points),
    ...surchargeLine(freeZone, fee),
    "",
    `Dirección: ${shortAddress(address as string, typedAddress)}`,
    ...scheduledLine(data.scheduled_text),
    ...notAvailableLine(notAvailable),
    ...noteLine(data.notes),
    "",
    total === 0 && (amountOf(credit) > 0 || rewardDiscount(data.reward) > 0) ? coveredPrompt(amountOf(credit), rewardDiscount(data.reward)) : PAYMENT_QUESTION,
  ].join("\n");
}

/** Pedido programado: la hora exacta que el servidor validó («mañana a las 13:00»); el cliente la ve antes de confirmar. */
export function scheduledLine(text: unknown): string[] {
  return typeof text === "string" && text.trim() ? [`Programado para: ${oneLine(text, 60)}`] : [];
}

/** Lo que el cliente pidió y no está en la carta (lo declara el modelo; no viaja al servidor): sin esta línea el pedido saldría sin ese producto y sin aviso. */
export function notAvailableLine(items: readonly string[]): string[] {
  const names = items.map((i) => oneLine(i, 60)).filter(Boolean);
  return names.length > 0 ? [`No lo trabajamos: ${names.join(", ")}`] : [];
}

/** Indicaciones del cliente que el servidor guardó en el borrador: se muestran para que vea que quedaron. */
export function noteLine(notes: unknown): string[] {
  return typeof notes === "string" && notes.trim() ? [`Nota: ${oneLine(notes, 300)}`] : [];
}

function rewardDiscount(reward: unknown): number {
  return typeof reward === "object" && reward !== null ? amountOf((reward as Record<string, unknown>).discount) : 0;
}

/** Línea del canje de puntos: solo con los datos del servidor y si descuenta algo (el total ya viene rebajado). */
export function rewardLine(reward: unknown): string[] {
  if (typeof reward !== "object" || reward === null) return [];
  const { name, points_cost: cost, discount } = reward as Record<string, unknown>;
  return typeof name === "string" && isNum(cost) && isNum(discount) && discount > 0 ? [`Canje: ${oneLine(name, 60)} (${Math.round(cost)} puntos): −${money(discount)}`] : [];
}

/** Línea del saldo a favor: solo con el valor del servidor y si descuenta algo (el total ya viene rebajado). */
export function creditLine(credit: unknown): string[] {
  return isNum(credit) && credit > 0 ? [`Saldo a favor aplicado: −${money(credit)}`] : [];
}

/** Aviso de recargo: solo si el servidor dice que hay zona gratis y esta dirección paga envío. */
export function surchargeLine(freeZone: unknown, fee: unknown): string[] {
  return freeZone === true && isNum(fee) && fee > 0 ? ["", `Tu dirección está fuera de la zona de envío gratis: tiene un recargo de envío de ${money(fee)}.`] : [];
}

/** Línea de puntos del resumen: solo con el valor del servidor (misma cuenta que al acreditar) y si suma algo. */
export function pointsLine(points: unknown): string[] {
  return isNum(points) && Math.floor(points) > 0 ? [`⭐ Sumás ${Math.floor(points)} puntos con esta compra`] : [];
}

const CITY_LIKE = /buenos aires|ciudad aut|comuna|argentina|provincia|partido|^c?\d{4}[a-z]{0,3}$/i;
const EXTRA_RE = /\b(?:piso\s*\S+|p\.?\s*\d+\S*|(?:dto|dpto|depto|departamento)\.?\s*\S+|\d+\s*°\s*[a-z]?|lote\s*\S+|casa\s*\S+|timbre\s*\S+|torre\s*\S+|local\s*\S+)/gi;

/**
 * Dirección corta para el cliente: "calle altura, piso/depto, barrio". La calle, la altura y el barrio salen de
 * la dirección que validó el servidor (geocoder, que trae de más: lugar, comuna, CP, país); el piso/depto, de lo
 * que escribió el cliente. Si no se puede interpretar, se usa lo que escribió el cliente.
 */
export function shortAddress(resolved: string, typed?: string): string {
  const written = typed ? stripLinks(typed) : "";
  const parts = stripLinks(resolved).split(",").map((p) => p.trim()).filter(Boolean);
  const abbr = (s: string) => s.replace(/^avenida\s+/i, "Av. ");
  let street = "";
  let barrio: string | undefined;
  const numIdx = parts.findIndex((p) => /^\d{1,6}[a-z]?$/i.test(p));
  if (numIdx >= 0 && parts[numIdx + 1]) {
    street = `${abbr(parts[numIdx + 1])} ${parts[numIdx]}`;
    barrio = parts[numIdx + 2];
  } else {
    // Sin altura en el geocoder, «Comuna 14» o «Provincia 3» también tienen forma de "texto + número": no son calle.
    const idx = parts.findIndex((p) => /\D+\s\d{1,6}\b/.test(p) && !CITY_LIKE.test(p));
    if (idx >= 0) {
      street = abbr(parts[idx]);
      barrio = parts[idx + 1];
    }
  }
  // Sin la coma o el punto que el cliente pegó al escribir «depto A,»: si no, el resumen sale con «,,».
  const extra = (written.match(EXTRA_RE) ?? []).map((e) => e.trim().replace(/[,;.\s]+$/, "")).join(" ") || splitAddressExtra(written).extra;
  if (!street) return oneLine(written || stripLinks(resolved), 120);
  const pieces = [street, extra, barrio && !CITY_LIKE.test(barrio) ? barrio : ""].filter(Boolean);
  return oneLine(pieces.join(", "), 120);
}

/**
 * Flujo de pago en tres pasos: resumen (termina con esta pregunta) → el cliente elige efectivo o Mercado Pago →
 * resumen final con la forma de pago ("Pago: …" + FINAL_PROMPT) → SÍ literal → confirmar. Un SÍ suelto al primer
 * resumen no elige nada: se le vuelve a preguntar la forma de pago.
 */
export const PAYMENT_QUESTION = "¿Cómo vas a pagar: efectivo o Mercado Pago?";
export const FINAL_PROMPT = "Respondé SÍ para confirmar.";
/** El saldo a favor y/o el canje cubren todo (total $0): no hay forma de pago que elegir, el SÍ confirma directo. */
export const COVERED_MARKER = "Tu saldo a favor cubre todo el pedido.";
const COVERED_BY_REWARD = "Tu canje cubre todo el pedido.";
const COVERED_BY_BOTH = "Tu canje y tu saldo a favor cubren todo el pedido.";
const COVERED_MARKERS = [COVERED_MARKER, COVERED_BY_REWARD, COVERED_BY_BOTH] as const;
export const COVERED_PROMPT = `${COVERED_MARKER} ¿Lo confirmo? Respondé SÍ.`;
/** Pregunta del resumen de $0 según qué lo cubre (la plantilla nunca dice «saldo a favor» si fue solo el canje). */
function coveredPrompt(credit: number, discount: number): string {
  return `${credit > 0 && discount > 0 ? COVERED_BY_BOTH : discount > 0 ? COVERED_BY_REWARD : COVERED_MARKER} ¿Lo confirmo? Respondé SÍ.`;
}
const amountOf = (value: unknown): number => (isNum(value) ? value : 0);
// Las marcas se leen en su renglón: una nota del cliente con el mismo texto no puede hacerse pasar por ellas.
const hasLine = (text: string, matches: (line: string) => boolean): boolean => text.split("\n").some(matches);
/** Resumen cuyo total quedó en $0 por el saldo a favor y/o el canje. */
export const coversAll = (summary: string | null): boolean => summary !== null && summary.startsWith(QUOTE_MARKER) && hasLine(summary, (l) => COVERED_MARKERS.some((m) => l.startsWith(m)));
/** Qué cubrió el resumen de $0: para decir la verdad en la confirmación. */
export function coveredBy(summary: string | null): "both" | "reward" | "credit" | null {
  if (!coversAll(summary)) return null;
  const has = (marker: string): boolean => hasLine(summary!, (l) => l.startsWith(marker));
  return has(COVERED_BY_BOTH) ? "both" : has(COVERED_BY_REWARD) ? "reward" : "credit";
}

export type BotPaymentMethod = "Efectivo" | "Mercado Pago";

/** Dirección del local por defecto (la real sale de `local_direccion`, ver `BotSettings.localAddress`). */
export const LOCAL_ADDRESS = DEFAULT_LOCAL_ADDRESS;
/** Inicio de la línea del resumen de un retiro; no depende de la dirección, así el resumen se reconoce aunque ésta cambie. */
export const PICKUP_LINE_PREFIX = "Para retirar en el local (";
/** Línea del resumen de un retiro: la reemplaza a «Envío» y «Dirección». También marca el resumen como de retiro. */
export const pickupLine = (localAddress: string = DEFAULT_LOCAL_ADDRESS): string => `${PICKUP_LINE_PREFIX}${oneLine(localAddress, 120)})`;
export const PICKUP_LINE = pickupLine();
/** El resumen (o el mensaje) es el de un pedido para retirar. */
export const isPickupSummary = (text: string | null): boolean => text !== null && text.startsWith(QUOTE_MARKER) && hasLine(text, (l) => l.startsWith(PICKUP_LINE_PREFIX));

/** Palabras permitidas al elegir la forma de pago ("sí, en efectivo porfa", "con mp"). Cualquier otra = no es una elección limpia. */
const PAYMENT_WORDS: ReadonlySet<string> = new Set([
  "si", "sii", "sip", "dale", "ok", "efectivo", "cash", "mercado", "pago", "mp", "mercadopago", "con", "en", "por", "favor", "porfa",
  "gracias", "voy", "a", "pagar", "pago", "pagaria", "prefiero", "el", "la", "de", "una", "link", "mejor",
  "cambio", "cambia", "cambiar", "cambialo", "cambiamelo", "quiero", "al", "mas", "bien", "lo", "que", "sea",
]);

const ACK_ONLY = /^(?:(?:si|sii|sip|dale|ok|okey|oka|bueno|listo|gracias|genial|perfecto|joya|barbaro|de una|por favor|porfa)\s*)+$/;

/** Un «gracias» o un emoji solo: no hay nada que anotar. */
export const isAffirmativeReplyNoise = (text: string): boolean => ACK_ONLY.test(normalizeAnswer(text));

/** Forma de pago que eligió el cliente; null si el mensaje no es una elección clara (o nombra las dos). */
export function paymentChoice(text: string): BotPaymentMethod | null {
  if (text.length > 80) return null;
  const words = normalizeAnswer(text).split(" ").filter(Boolean);
  if (words.length === 0 || words.length > 8 || !words.every((w) => PAYMENT_WORDS.has(w))) return null;
  const cash = words.some((w) => w === "efectivo" || w === "cash");
  const mp = words.some((w) => w === "mp" || w === "mercado" || w === "mercadopago" || w === "link");
  return cash === mp ? null : cash ? "Efectivo" : "Mercado Pago";
}

/** Forma de pago del resumen final (línea "Pago: …") o del aviso de reintento; null si no hay una elegida. */
export function chosenPayment(lastBot: string | null): BotPaymentMethod | null {
  // Saldo a favor total: no hay forma de pago que elegir; se usa Efectivo para no abrir un pago de Mercado Pago (con MP el servidor también crea el pedido directo si el saldo cubre todo).
  if (coversAll(lastBot)) return "Efectivo";
  const m = lastBot?.match(/^Pago: (Efectivo|Mercado Pago)$/m) ?? (lastBot?.startsWith(QUOTE_MARKER) ? null : lastBot?.match(/\((Efectivo|Mercado Pago)\)/));
  return (m?.[1] as BotPaymentMethod | undefined) ?? null;
}

/** Resumen final: el mismo resumen del servidor con la forma de pago elegida y el pedido de SÍ. */
export function renderFinalSummary(summary: string, method: BotPaymentMethod): string | null {
  if (!summary.startsWith(QUOTE_MARKER) || chosenPayment(summary)) return null;
  const body = summary.split("\n").filter((l) => l !== PAYMENT_QUESTION && !/^Respondé SÍ/.test(l));
  const how = method === "Efectivo" ? "Pago: Efectivo" : "Pago: Mercado Pago";
  const cash = isPickupSummary(summary) ? "Pagás en el local al retirar." : "Pagás al recibir.";
  const note = method === "Efectivo" ? cash : "Te mando el link de pago.";
  return [...body, how, `${note} ${FINAL_PROMPT}`].join("\n");
}

/** Vuelve un resumen final ("Pago: …") al resumen del servidor con la pregunta de pago (para cambiar la forma de pago). */
export function baseSummary(summary: string): string | null {
  if (!summary.startsWith(QUOTE_MARKER)) return null;
  if (!chosenPayment(summary)) return summary;
  const body = summary.split("\n").filter((l) => !/^Pago: /.test(l) && !l.endsWith(FINAL_PROMPT));
  return [...body, PAYMENT_QUESTION].join("\n");
}

/** Resumen final con otra forma de pago (el cliente cambió de idea en el resumen final). */
export function switchPayment(finalSummary: string, method: BotPaymentMethod): string | null {
  const base = baseSummary(finalSummary);
  return base ? renderFinalSummary(base, method) : null;
}

const BOT_METHODS: readonly BotPaymentMethod[] = ["Efectivo", "Mercado Pago"];

/** Medios que informa el servidor en `payment_methods`; null si el campo no viene (app vieja): se mantiene la pregunta de siempre. */
export function paymentMethodsOf(value: unknown): BotPaymentMethod[] | null {
  if (!Array.isArray(value)) return null;
  return BOT_METHODS.filter((m) => value.includes(m));
}

/** Medio que nombró el cliente en el turno; null si no nombró ninguno o nombró los dos. */
export function requestedPayment(text: string): BotPaymentMethod | null {
  const n = normalizeAnswer(text);
  const cash = /\b(efectivo|cash)\b/.test(n);
  const mp = /\b(mercado ?pago|mp)\b/.test(n);
  return cash === mp ? null : cash ? "Efectivo" : "Mercado Pago";
}

const NOTICE_PREFIX = "Aviso: ";
export const unavailableNotice = (unavailable: BotPaymentMethod, instead: BotPaymentMethod): string =>
  `${NOTICE_PREFIX}${unavailable} no está disponible por ahora. Podés pagar con ${instead}.`;

/** Inserta el aviso justo antes de la línea «Pago: …» (reemplaza uno anterior); sin esa línea devuelve el resumen igual. */
function withNotice(summary: string, notice: string): string {
  const lines = summary.split("\n").filter((l) => !l.startsWith(NOTICE_PREFIX));
  const at = lines.findIndex((l) => l.startsWith("Pago: "));
  return at < 0 ? summary : [...lines.slice(0, at), notice, ...lines.slice(at)].join("\n");
}

/** Con un solo medio habilitado no se pregunta: el resumen sale ya con ese medio, avisando si el cliente pidió el otro. */
export function summaryForOnlyMethod(summary: string, only: BotPaymentMethod, requested: BotPaymentMethod | null): string | null {
  const final = renderFinalSummary(summary, only);
  return final && requested && requested !== only ? withNotice(final, unavailableNotice(requested, only)) : final;
}

/** Tras un `payment_not_supported`: el mismo resumen con el otro medio (si el servidor dice que está) y el aviso del que falló. */
export function switchedAfterRejection(lastBot: string | null, available: readonly string[] | undefined): string | null {
  const chosen = chosenPayment(lastBot);
  if (!lastBot || !chosen || coversAll(lastBot) || !available || available.includes(chosen)) return null;
  const other = chosen === "Efectivo" ? "Mercado Pago" : "Efectivo";
  if (!available.includes(other)) return null;
  const switched = switchPayment(lastBot, other);
  return switched ? withNotice(switched, unavailableNotice(chosen, other)) : null;
}

/** Total del resumen ("$19.500"), para el recordatorio. */
export function summaryTotal(summary: string): string | null {
  return summary.match(/^\*?Total: (\$[\d.]+)\*?$/m)?.[1] ?? null;
}

/**
 * Recordatorio que se agrega a una respuesta de otro tema mientras hay un resumen sin confirmar: no pierde el hilo.
 * Resumen final → pide el SÍ; primer resumen → vuelve a preguntar la forma de pago.
 */
export function pendingReminder(pending: string): string | null {
  const op = pendingOperation(pending);
  if (op !== "confirm" && op !== "pay") return null;
  const total = summaryTotal(pending);
  const head = `Tenés un pedido sin confirmar${total ? ` (${total})` : ""}.`;
  return op === "confirm" ? `${head} ¿Seguimos? ${FINAL_PROMPT}` : `${head} ${PAYMENT_QUESTION}`;
}

/** Inicio de la confirmación de un pedido en efectivo (también marca de "ya no hay nada que confirmar"). */
export const CASH_MARKER = "¡Listo! Tu pedido quedó confirmado";

const COVERED_TEXT = { credit: "pagado con tu saldo a favor", reward: "cubierto con tu canje de puntos", both: "cubierto con tu canje de puntos y tu saldo a favor" } as const;

export function renderCashConfirmation(orderCode: string, total: number | null, minutes: number | null, pickup = false, localAddress: string = DEFAULT_LOCAL_ADDRESS, scheduledText?: string, covered: keyof typeof COVERED_TEXT | null = null): string {
  const when = pickup ? "al retirar" : "al recibir";
  const amount = total === 0 ? ` Quedó ${COVERED_TEXT[covered ?? "credit"]}.` : total !== null ? ` Total: ${money(total)}, en efectivo ${when}.` : ` Pagás en efectivo ${when}.`;
  // Programado: la hora acordada reemplaza a la demora estimada (texto libre dentro de la ventana de 24 h, sin plantilla nueva de Meta).
  const eta = scheduledText ? `\nQuedó programado para ${oneLine(scheduledText, 60)}.` : minutes ? `\nDemora estimada: unos ${minutes} minutos.` : "";
  if (pickup) return `${CASH_MARKER} ✅ Número de pedido: ${oneLine(orderCode, 20)}.${amount}${eta}\nTe avisamos por acá cuando esté listo. Te esperamos en ${oneLine(localAddress, 120)} 🙌`;
  return `${CASH_MARKER} ✅ Número de pedido: ${oneLine(orderCode, 20)}.${amount}${eta}\nTe avisamos por acá cuando salga 🛵`;
}

export const PAYMENT_LINK_MARKER = "¡Listo! Para confirmar";

export function renderPaymentMessage(paymentUrl: string, total: number | null, scheduledText?: string): string {
  const amount = total !== null ? ` por ${money(total)}` : "";
  const programado = scheduledText ? ` Queda programado para ${oneLine(scheduledText, 60)}.` : "";
  return `${PAYMENT_LINK_MARKER} tu pedido${amount} pagá con Mercado Pago acá: ${paymentUrl}\nTu pedido se confirma cuando se acredite el pago.${programado} El link vence en 30 minutos.`;
}

/** Pregunta si retira en el local o lo mandan (con la dirección del local). */
export const askFulfillmentAt = (localAddress: string): string =>
  `¿Lo retirás en el local (${oneLine(localAddress, 120)}) o te lo mandamos? Si es envío, pasame la dirección completa: calle y altura y, si es departamento, piso y depto.`;

export const ORDER_REPLIES = {
  cancelled: "Listo, cancelamos tu pedido.",
  cancelledUnpaid: "Listo, cancelamos tu pedido 👍. No se cobró nada. Si querés, armamos otro cuando quieras.",
  cancelledCash: "Listo, ya cancelamos tu pedido 👍",
  cancelledPaid: "Listo, ya cancelamos tu pedido 👍 Perdón por el lío. Como ya estaba pagado, te paso con una persona del local que te ayuda con el pago y, si querés, con un pedido nuevo a la dirección correcta.",
  noOrderHandoff: "No encontré un pedido en curso a tu nombre 😕. Te paso con una persona del local para que lo revise con vos.",
  draftDropped: "Listo, dejamos ese pedido sin confirmar: no se cobró nada. Si querés, armamos otro cuando quieras.",
  alreadyCancelled: "Tu pedido ya está cancelado. Si querés, armamos uno nuevo.",
  unavailable: "Tuve un problema, probá de nuevo en un momento.",
  retryLater: "Reintentá en un momento.",
  humanHas: "Ya te está atendiendo una persona del local, en breve te responde.",
  noOrder: "No tenés un pedido en curso.",
  productNotFound: "Ese producto no lo encontré, ¿me decís cuál querés?",
  startOver: "Decime qué querés pedir y la dirección de entrega, y te armo el resumen.",
  requote: "Ese resumen ya no está vigente. Decime de nuevo qué querés pedir y la dirección, y te armo uno nuevo.",
  invalidQuote: "No pude armar el resumen con esos datos. Decime qué productos querés y a qué dirección te lo mandamos.",
  askFulfillment: askFulfillmentAt(DEFAULT_LOCAL_ADDRESS),
  askStreetNumber: "Para armar el pedido necesito la dirección completa: calle y altura (el número) y, si es departamento, piso y depto. ¿Me la pasás?",
  mpOnly: "Por WhatsApp se puede pagar en efectivo (al recibir) o con Mercado Pago.",
} as const;

export const disabledReply = (appUrl: string): string =>
  `Por ahora los pedidos por WhatsApp no están disponibles, hacelo desde la web: ${appUrl}/cliente`;

const EXPLAIN_CODES = new Set(["min_order", "total_changed"]);
const REQUOTE_CODES = new Set(["no_draft", "expired", "not_confirmed", "claim_lost"]);
/** Códigos con los que el servidor rechaza una operación con un motivo ya redactado en español. */
const REASON_CODES = new Set(["rejected", "http_409", "schedule_invalid", "address_not_found"]);

export interface ErrorContext {
  appUrl: string;
  hours?: { open: string; close: string; days?: readonly number[] };
  op?: "quote" | "confirm" | "cancel" | "status";
  /** Dirección del local: va en la pregunta cuando un producto es solo para retirar. */
  localAddress?: string;
}

/** Falla que vale la pena reintentar (red, timeout, respuesta inválida, 5xx, 429, `unavailable`). */
export function isTransient(failure: OrderFailure): boolean {
  return failure.kind === "network" || failure.kind === "timeout" || failure.kind === "bad_response" ||
    failure.status >= 500 || failure.status === 429 || failure.code === "unavailable";
}

/** Mensaje en español para cada rechazo del servidor (o falla de red). Solo arma el texto; `fail` decide si deriva. */
export function errorReply(failure: OrderFailure, ctx: ErrorContext | string): string {
  const { appUrl, hours, op, localAddress } = typeof ctx === "string" ? ({ appUrl: ctx } as ErrorContext) : ctx;
  const { code, kind } = failure;
  const why = oneLine(failure.error, 200);
  if (kind === "not_configured" || code === "orders_disabled" || code === "not_configured") return disabledReply(appUrl);
  if (code === "limit_exceeded") return `${why} También podés hacer tu pedido desde la web: ${appUrl}/cliente`;
  if (code === "forbidden") return ORDER_REPLIES.retryLater;
  if (code === "human_takeover") return ORDER_REPLIES.humanHas;
  if (code === "payment_not_supported") return why || ORDER_REPLIES.mpOnly;
  if (code === "closed") {
    return hours ? `Ahora estamos cerrados. Atendemos ${describeScheduleInline(hours)}.` : "Ahora estamos cerrados.";
  }
  if (code === "product_unavailable") return ORDER_REPLIES.productNotFound;
  if (code === "out_of_zone") return why || "Por ahora no llegamos a esa dirección.";
  if (code === "points_unavailable") return why || POINTS_UNAVAILABLE_REPLY;
  if (code === "reward_invalid") return op === "confirm" ? rewardFailedReply(why) : `${why || "No pude aplicar el canje de puntos."} ¿Querés que armemos el pedido sin el canje?`;
  if (code === "pickup_only") return `${why} ¿Lo retirás por el local${localAddress ? ` (${localAddress})` : ""} o lo saco del pedido?`;
  if (code === "promo_unavailable") return `${why || "Esa promo no está disponible ahora."} ¿Querés pedir otra cosa?`;
  if (EXPLAIN_CODES.has(code)) return `${why} Si querés, armamos el pedido de nuevo.`;
  if (REQUOTE_CODES.has(code)) return ORDER_REPLIES.requote;
  if (REASON_CODES.has(code) && failure.error) {
    return op === "cancel" && /no encontr/i.test(failure.error) ? ORDER_REPLIES.noOrder : why;
  }
  return ORDER_REPLIES.unavailable;
}

export const POINTS_UNAVAILABLE_REPLY = "El canje de puntos no está disponible en este canal.";

/** Falla del canje al confirmar: se explica, no se crea nada y se ofrece seguir sin canje (el hilo del resumen queda cerrado: un SÍ suelto no repite el error). */
export const rewardFailedReply = (why: string): string =>
  `No pude aplicar el canje: ${why || "ya no se puede usar."} No se creó el pedido ni se descontó nada. Si querés, lo armamos de nuevo sin el canje: decime qué querés pedir y la dirección.`;

/** Estado mutable de UN turno (se crea por turno; nunca se comparte entre conversaciones). */
export interface OrderTurnState {
  /** Hubo `quote_order` en este turno: bloquea `confirm_order`. */
  quoted: boolean;
  /** Respuesta fija que reemplaza el texto del modelo. */
  fixedReply: string | null;
  /** El pedido quedó confirmado en este turno (efectivo creado o link de pago enviado): habilita el tip de registro. */
  confirmed?: boolean;
  /** El flujo derivó a una persona en este turno: la respuesta fija sale igual (sin el rechequeo de pausa). */
  handedOff?: boolean;
  /** Rechazos de opciones (gustos, bebidas de promo) devueltos al modelo en este turno; después la pregunta sale armada en código. */
  optionErrors?: number;
  /** Cotizaciones devueltas al modelo en este turno por no coincidir con el texto del cliente (ver quote-check.ts). */
  quoteChecks?: number;
}

export interface OrderTurn {
  client: OrdersClient;
  repo: BotRepo;
  conversation: BotConversation;
  /** Último wamid entrante del turno: lo fija el turno, no el modelo. */
  inboundWamid: string;
  /** Texto del turno (ya con audios resueltos). */
  inboundText: string;
  hasAudio: boolean;
  /** Último mensaje que el bot le mandó al cliente. */
  lastBotMessage: string | null;
  /** Hay un resumen reciente sin link de pago todavía (pedido armado pero no confirmado). */
  recentQuote?: boolean;
  /** El último mensaje de sistema fue el link de pago: ya no hay nada que confirmar. */
  recentPayment?: boolean;
  appUrl: string;
  hours: { open: string; close: string; days?: readonly number[] };
  /** Demora estimada (minutos) para la confirmación de un pedido en efectivo. */
  estimatedMinutes?: number;
  /** Dirección del local (`BotSettings.localAddress`); si falta, la de por defecto. */
  localAddress?: string;
  /** Link de registro firmado para este teléfono (el mismo del tip de registro); sin él se manda al registro del portal. */
  signupLink?: () => Promise<string | null>;
  state: OrderTurnState;
}

export const localAddressOf = (t: Pick<OrderTurn, "localAddress">): string => t.localAddress ?? DEFAULT_LOCAL_ADDRESS;

export const newOrderState = (): OrderTurnState => ({ quoted: false, fixedReply: null });

export const common = (t: OrderTurn) => ({ conversationId: t.conversation.id, inboundWamid: t.inboundWamid });
const SENT = { ok: false, note: "El cliente ya recibió la respuesta. No agregues nada más." } as const;

/** Deriva a una persona con un mensaje fijo (el cliente nunca queda sin saber qué pasa). */
export async function handOff(t: OrderTurn, message: string): Promise<typeof SENT> {
  await t.repo.setTakeover(t.conversation.id);
  t.state.handedOff = true;
  t.state.fixedReply = message;
  return SENT;
}

const HANDOFF_SUFFIX = "Te paso con una persona del local para ver cómo lo resolvemos.";

/** Tantas veces por turno se le devuelve al modelo un rechazo de opciones para que pregunte; después la pregunta sale armada en código. */
const MAX_OPTION_RETRIES = 2;

export async function fail(t: OrderTurn, response: OrderFailure, op: "quote" | "confirm" | "cancel" | "status"): Promise<unknown> {
  // Rechazo de opciones al cotizar: es un dato que falta, no un error para el cliente. Vuelve al modelo (o sale la pregunta en código).
  if (op === "quote" && REASON_CODES.has(response.code) && isOptionError(response.error)) {
    t.state.quoted = false;
    t.state.optionErrors = (t.state.optionErrors ?? 0) + 1;
    const question = optionQuestion(response.error);
    if (t.state.optionErrors > MAX_OPTION_RETRIES) {
      t.state.fixedReply = question;
      return SENT;
    }
    return { ok: false, error: `Faltan o sobran opciones: ${cleanOptionName(oneLine(response.error, 400))} NO le muestres este texto al cliente: preguntale en UNA línea cuáles elige (solo los nombres, sin códigos ni «$0») y volvé a cotizar con los option_id de grupos_de_opciones.`, ask: question };
  }
  // Fallo transitorio de confirm/cancel: se ofrece reintentar con un SÍ (la plantilla dice cuál operación).
  if ((op === "confirm" || op === "cancel") && isTransient(response)) {
    // El reintento de confirmar lleva la forma de pago elegida: el SÍ siguiente confirma con la misma.
    const method = op === "confirm" ? chosenPayment(t.lastBotMessage) : null;
    t.state.fixedReply = op === "confirm" ? `${RETRY_CONFIRM}${method ? ` (${method})` : ""} ${RETRY_SUFFIX}` : `${RETRY_CANCEL} ${RETRY_SUFFIX}`;
    return SENT;
  }
  if (op === "confirm" && response.code === "payment_not_supported") {
    const switched = switchedAfterRejection(t.lastBotMessage, response.paymentMethods);
    if (switched) {
      t.state.fixedReply = switched;
      return SENT;
    }
  }
  if (response.code === "account_required") {
    t.state.fixedReply = await accountRequiredReply(t);
    return SENT;
  }
  if (response.code === "relink_required") {
    t.state.fixedReply = relinkRequiredReply(t);
    return SENT;
  }
  const message = errorReply(response, { appUrl: t.appUrl, hours: t.hours, op, localAddress: localAddressOf(t) });
  // Pedido por encima del tope: el mensaje promete una persona, así que se deriva de verdad.
  if (response.code === "limit_exceeded") return handOff(t, message);
  // Cancelar rechazado (ya en preparación, fuera de término, sin pedido): se explica y se deriva enseguida.
  if (op === "cancel" && (REASON_CODES.has(response.code) || response.status === 404)) {
    return handOff(t, message === ORDER_REPLIES.noOrder ? ORDER_REPLIES.noOrderHandoff : `${message} ${HANDOFF_SUFFIX}`);
  }
  t.state.fixedReply = message;
  return SENT;
}

const ownKeys = (value: unknown, allowed: readonly string[]): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) && Object.keys(value).every((k) => allowed.includes(k));

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface QuoteArgs {
  items: { product_id: string; qty: number; options?: { option_id: number; qty: number }[] }[];
  /** Obligatoria para un envío; en retiro se ignora. */
  address?: string;
  /** Lo que dijo el modelo; si falta, lo decide `runQuote` (ver `resolvePickup`). */
  fulfillment?: "delivery" | "pickup";
  notes?: string;
  /** Pedido programado: «YYYY-MM-DDTHH:mm» en hora de Argentina. El servidor lo valida. Ausente = lo antes posible. */
  scheduled_for?: string;
  /** Productos pedidos que no están en la carta: solo para avisarle al cliente en el resumen, no se manda al servidor. */
  not_available?: string[];
  /** Canje de puntos pedido por el cliente (id de `REWARDS`). */
  reward_id?: string;
  /** Nombre que dijo el cliente, ya limpio. Un valor inservible se ignora: no invalida la cotización. */
  customer_name?: string;
}
const MAX_NOT_AVAILABLE = 5;
const MAX_NOT_AVAILABLE_CHARS = 60;

const MAX_LINE_OPTIONS = 30;
/** Tope de una línea (el servidor valida lo mismo): las empanadas sueltas de un gusto pueden pasar 100. */
export const MAX_LINE_QTY = 500;

/** Opciones de una línea (sabores, bebidas): option_id entero, qty entero 1..100, máx. 30. */
function parseLineOptions(value: unknown): { option_id: number; qty: number }[] | null {
  if (!Array.isArray(value) || value.length > MAX_LINE_OPTIONS) return null;
  const out: { option_id: number; qty: number }[] = [];
  for (const o of value as unknown[]) {
    if (!ownKeys(o, ["option_id", "qty"])) return null;
    const { option_id: optionId, qty } = o;
    if (typeof optionId !== "number" || !Number.isInteger(optionId) || typeof qty !== "number" || !Number.isInteger(qty) || qty < 1 || qty > 100) return null;
    out.push({ option_id: optionId, qty });
  }
  return out;
}

/** `not_available`: hasta 5 textos, recortados a 60 caracteres; null si no cumple (el vacío o ausente es lista vacía). */
function parseNotAvailable(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MAX_NOT_AVAILABLE) return null;
  const out: string[] = [];
  for (const v of value as unknown[]) {
    if (typeof v !== "string") return null;
    if (v.trim()) out.push(v.trim().slice(0, MAX_NOT_AVAILABLE_CHARS));
  }
  return out;
}

/** Esquema estricto: ni precios, ni totales, ni cliente. Del canje solo el id de la recompensa; los puntos los valida el servidor. */
export function parseQuoteArgs(args: unknown): QuoteArgs | null {
  if (!ownKeys(args, ["items", "address", "fulfillment", "notes", "scheduled_for", "not_available", "reward_id", "customer_name"]) || !Array.isArray(args.items)) return null;
  if (args.reward_id !== undefined && !REWARDS.some((r) => r.id === args.reward_id)) return null;
  const reward = typeof args.reward_id === "string" ? { reward_id: args.reward_id } : {};
  if (args.scheduled_for !== undefined && (typeof args.scheduled_for !== "string" || args.scheduled_for.trim().length < 10 || args.scheduled_for.length > 40)) return null;
  const scheduled = typeof args.scheduled_for === "string" ? { scheduled_for: args.scheduled_for.trim() } : {};
  const raw = args.fulfillment;
  if (raw !== undefined && raw !== "delivery" && raw !== "pickup") return null;
  const fulfillment: QuoteArgs["fulfillment"] = raw;
  // La dirección es opcional (retiro en el local); si viene, tiene que ser un texto razonable.
  if (args.address !== undefined && typeof args.address !== "string") return null;
  const address = typeof args.address === "string" ? args.address.trim() : "";
  if (address.length > 200 || (address.length > 0 && address.length < 5) || args.items.length < 1 || args.items.length > 30) return null;
  const missing = parseNotAvailable(args.not_available);
  if (missing === null) return null;
  const name = cleanOrderName(args.customer_name);
  const head = { ...(address ? { address } : {}), ...(fulfillment ? { fulfillment } : {}), ...scheduled, ...reward, ...(name ? { customer_name: name } : {}), ...(missing.length > 0 ? { not_available: missing } : {}) };
  const items: QuoteArgs["items"] = [];
  for (const item of args.items as unknown[]) {
    if (!ownKeys(item, ["product_id", "qty", "options"])) return null;
    const { product_id: id, qty } = item;
    if (typeof id !== "string" || !UUID.test(id) || typeof qty !== "number" || !Number.isInteger(qty) || qty < 1 || qty > MAX_LINE_QTY) return null;
    if (item.options === undefined) {
      items.push({ product_id: id, qty });
      continue;
    }
    const options = parseLineOptions(item.options);
    if (!options) return null;
    items.push({ product_id: id, qty, options });
  }
  if (args.notes === undefined) return { items, ...head };
  if (typeof args.notes !== "string") return null;
  const notes = args.notes.trim().slice(0, 300);
  return notes ? { items, ...head, notes } : { items, ...head };
}

/** La dirección trae altura (cualquier dígito) o dice que no tiene («s/n», «sin número»). Piso y depto no reemplazan a la altura. */
export function hasStreetNumber(address: string): boolean {
  return /\d/.test(address.replace(EXTRA_RE, " ")) || /\bs\/n\b|sin\s+n[uú]mero/i.test(address);
}

/** Tantas veces por turno se le devuelve al modelo una cotización que contradice lo que escribió el cliente; después se cotiza igual. */
const MAX_QUOTE_CHECKS = 2;

/** Compara las líneas con el texto del cliente (variante «con/sin gas», «grande/porción», cantidades). Sin menú legible no controla. */
async function quoteMismatch(t: OrderTurn, items: QuoteArgs["items"]): Promise<string | null> {
  if ((t.state.quoteChecks ?? 0) >= MAX_QUOTE_CHECKS) return null;
  const menu = await t.repo.menu().catch(() => []);
  const error = checkQuoteAgainstText(t.inboundText, items, menu);
  if (error) t.state.quoteChecks = (t.state.quoteChecks ?? 0) + 1;
  return error;
}

/** El cliente dice que retira en el local («para retirar», «paso a buscar», «lo busco», «take away»). Mira todo el texto del turno (ráfaga combinada). */
export function wantsPickup(text: string): boolean {
  const t = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return /\b(retir(o|ar|amos|an|a)|retiro|paso a buscar|lo busco|la busco|los busco|voy a buscar|voy a retirar|take ?away|para llevar)\b/.test(t) && !/\b(no|sin) (retir|paso)/.test(t);
}

/**
 * Modalidad del pedido. Manda lo que dijo el modelo; si no dijo nada: el texto del turno pidió retiro («para retirar»,
 * «paso a buscar»), o el resumen anterior era de retiro y no se da una dirección nueva (editar un pedido para retirar).
 * Dar una dirección sin decir nada sobre retiro es un envío (cambio de idea: «mejor mandámelo a…»).
 */
export function resolvePickup(t: OrderTurn, parsed: QuoteArgs): boolean {
  if (parsed.fulfillment) return parsed.fulfillment === "pickup";
  if (wantsPickup(t.inboundText)) return true;
  return !parsed.address && isPickupSummary(t.lastBotMessage);
}

/** Todas las líneas son de productos que el local vende solo para retirar (`solo_retiro` en el menú). */
async function onlyPickupProducts(t: OrderTurn, items: readonly { product_id: string }[]): Promise<boolean> {
  const menu = await t.repo.menu().catch(() => [] as MenuItem[]);
  const byId = new Map(menu.map((p) => [p.id, p] as const));
  return items.length > 0 && items.every((i) => byId.get(i.product_id)?.solo_retiro === true);
}

/** Ids que no son de la carta (el modelo inventa slugs como «empanada_carne»): se nombran para que los busque. */
export function inventedProductIds(args: unknown): string[] {
  const items = (args as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return [];
  return items
    .map((item) => (item as { product_id?: unknown } | null)?.product_id)
    .filter((id): id is string => typeof id === "string" && !UUID.test(id));
}

/** Palabras sin tildes ni letras dobles («pizza» → «piza»): el modelo escribe «muza» por «muzza». */
const looseWords = (text: string): string[] => foldText(text).split(/[^a-z0-9]+/).map((w) => w.replace(/([a-z])\1+/g, "$1"));

const STOPWORDS = new Set(["de", "del", "y", "con", "la", "el", "los", "las", "piza", "un", "una"]);

/**
 * Productos de la carta cuyo nombre contiene todas las palabras del id inventado («empanada_de_carne» → «Empanada de carne»).
 * Se compara por raíz (5 letras) para tolerar plurales y «morron»/«morrones». Hasta 3 candidatos.
 */
export function suggestProducts(slug: string, menu: readonly MenuItem[]): { id: string; name: string }[] {
  const stems = looseWords(slug).filter((w) => w.length >= 2 && !STOPWORDS.has(w)).map((w) => w.slice(0, 5));
  if (stems.length === 0) return [];
  return menu
    .filter((p) => {
      const words = looseWords(p.name);
      return stems.every((s) => words.some((w) => w.startsWith(s)));
    })
    .slice(0, 3)
    .map((p) => ({ id: p.id, name: p.name }));
}

/**
 * Entre varios candidatos, el único cuyas palabras de más (las que no están en el id inventado, ej. «grande», «porción»)
 * aparecen todas en lo que escribió el cliente. Sin un único ganador, null.
 */
export function pickByText(slug: string, candidates: readonly { id: string; name: string }[], text: string): { id: string; name: string } | null {
  if (candidates.length === 1) return candidates[0]!;
  const slugStems = looseWords(slug).map((w) => w.slice(0, 5));
  const said = looseWords(text).filter(Boolean);
  const fits = candidates.filter((c) =>
    looseWords(c.name)
      .filter((w) => w.length >= 4 && !STOPWORDS.has(w) && !slugStems.some((s) => w.startsWith(s)))
      .every((w) => said.some((s) => s.startsWith(w.slice(0, 5)))));
  return fits.length === 1 ? fits[0]! : null;
}

/**
 * Reemplaza cada id inventado por el único producto de la carta que coincide con sus palabras. Si alguno no tiene
 * exactamente una coincidencia, devuelve null (se le pide al modelo que elija). El cliente igual ve el resumen antes de confirmar.
 */
export function resolveInventedIds(args: unknown, menu: readonly MenuItem[], text = ""): unknown | null {
  const items = (args as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return null;
  const resolved: unknown[] = [];
  for (const item of items) {
    const id = (item as { product_id?: unknown } | null)?.product_id;
    if (typeof id !== "string" || UUID.test(id)) {
      resolved.push(item);
      continue;
    }
    const match = pickByText(id, suggestProducts(id, menu), text);
    if (!match) return null;
    resolved.push({ ...(item as object), product_id: match.id });
  }
  return { ...(args as object), items: resolved };
}

/** Pasado este rato, un pedido del sitio sin cerrar se da por abandonado: su pago y su total no valen para el pedido de ahora. */
const SITE_ORDER_CONTEXT_MS = 60 * 60_000;

/**
 * Pedido del sitio de este turno o, si el turno es la respuesta a una pregunta del bot (la bebida de una promo), el último
 * de los mensajes recientes del cliente, con la forma de pago que quedó vigente: un pago explícito posterior gana.
 */
async function siteOrderContext(t: OrderTurn): Promise<{ order: SiteOrder | null; payment: BotPaymentMethod | null; quotedBefore: boolean }> {
  const current = parseSiteOrder(normalizeInbound(t.inboundText));
  if (current) return { order: current, payment: current.payment, quotedBefore: false };
  const history = await Promise.resolve().then(() => t.repo.history(t.conversation.id, 12, new Date(Date.now() - SITE_ORDER_CONTEXT_MS))).catch(() => []);
  let order: SiteOrder | null = null;
  let payment: BotPaymentMethod | null = null;
  let quotedBefore = false;
  for (const m of history) {
    if (m.direction !== "in") {
      if (m.body.startsWith(CASH_MARKER) || m.body.startsWith(PAYMENT_LINK_MARKER)) [order, payment] = [null, null];
      if (m.body.startsWith(QUOTE_MARKER)) quotedBefore = true;
      continue;
    }
    const screened = screenInbound(normalizeInbound(m.body));
    if (screened.inbound.verdict !== "ok") continue;
    const found = parseSiteOrder(normalizeInbound(screened.text));
    if (found) {
      order = found;
      payment = found.payment;
      quotedBefore = false;
    } else if (order) payment = paymentChoice(screened.text) ?? payment;
  }
  return { order, payment, quotedBefore };
}

/** Los productos cuestan distinto que en el sitio: el resumen lo dice (el envío y el saldo a favor quedan fuera de la comparación). */
export function withPriceNotice(summary: string, siteTotal: number | null | undefined, subtotal: unknown): string {
  if (typeof siteTotal !== "number" || !isNum(subtotal) || siteTotal === subtotal) return summary;
  return summary.replace(/^(Subtotal: .*)$/m, (line) => `${line}\nLos precios cambiaron respecto del sitio: antes ${money(siteTotal)} en productos.`);
}

export async function runQuote(t: OrderTurn, rawArgs: unknown): Promise<unknown> {
  let args = rawArgs;
  const invented = inventedProductIds(args);
  if (invented.length > 0) {
    const menu = await t.repo.menu().catch(() => [] as MenuItem[]);
    const fixed = resolveInventedIds(args, menu, t.inboundText);
    if (fixed) args = fixed;
  }
  const stillInvented = inventedProductIds(args);
  if (stillInvented.length > 0) {
    const menu = await t.repo.menu().catch(() => [] as MenuItem[]);
    const suggestions = stillInvented.slice(0, 10).map((slug) => ({ product_id_invalido: slug, usar_alguno_de: suggestProducts(slug, menu) }));
    return {
      ok: false,
      error: "Algunos product_id no existen. Usá el «id» exacto de la carta (formato 00000000-0000-4000-8000-…): en «sugerencias» está el id real de cada producto que nombraste; elegí el que corresponde a lo que pidió el cliente y volvé a llamar a quote_order con todos los productos. Si no hay sugerencia, buscalo con get_categoria. No le menciones esto al cliente.",
      sugerencias: suggestions,
    };
  }
  const parsed = parseQuoteArgs(args);
  if (!parsed) return { ok: false, error: "Argumentos inválidos: usá product_id (de get_menu), qty (entero entre 1 y 500 por línea; es un detalle interno: NUNCA se lo menciones al cliente), options opcional (hasta 30 de {option_id entero de grupos_de_opciones, qty entero 1 a 100}), fulfillment (\"delivery\" o \"pickup\" si retira en el local), address (obligatoria solo en envío) y como mucho 30 líneas. No envíes precios ni totales. Corregí y volvé a llamar; no inventes un motivo para el cliente." };
  // Solo productos «para retirar» y sin modalidad ni dirección: se cotiza retiro, sin preguntar envío o retiro.
  const pickup = resolvePickup(t, parsed) || (!parsed.fulfillment && !parsed.address && (await onlyPickupProducts(t, parsed.items)));
  if (!pickup) {
    // Sin dirección ni modalidad: se pregunta si retira o se lo mandan.
    if (!parsed.address) {
      t.state.fixedReply = parsed.fulfillment === "delivery" ? ORDER_REPLIES.askStreetNumber : askFulfillmentAt(localAddressOf(t));
      return SENT;
    }
    // Sin altura no hay repartidor que llegue: se pide el número antes de cotizar (el resumen sale con calle y altura).
    if (!hasStreetNumber(parsed.address)) {
      t.state.fixedReply = ORDER_REPLIES.askStreetNumber;
      return SENT;
    }
  }
  const mismatch = await quoteMismatch(t, parsed.items);
  if (mismatch) return { ok: false, error: mismatch };
  t.state.quoted = true;
  const { address, notes, items, scheduled_for: scheduledFor, not_available: notAvailable, reward_id: rewardId } = parsed;
  const siteOrder = await siteOrderContext(t);
  // El nombre del pedido del sitio lo lee el código; el que dijo el cliente por chat llega por el argumento del modelo.
  const customerName = cleanOrderName(siteOrder.order?.name) ?? parsed.customer_name;
  const when = { ...(scheduledFor ? { scheduled_for: scheduledFor } : {}), ...(rewardId ? { reward_id: rewardId } : {}), ...(customerName ? { customer_name: customerName } : {}) };
  const siteMark = siteOrder.order ? { site_order: siteOrder.order.number ? { number: siteOrder.order.number } : {} } : {};
  const body = pickup
    ? { ...common(t), items, fulfillment: "pickup" as const, ...(notes ? { notes } : {}), ...when, ...siteMark }
    : { ...common(t), items, address, ...(notes ? { notes } : {}), ...when, ...siteMark };
  const response = await t.client.quote(body);
  if (!response.ok) return fail(t, response, "quote");
  const methods = paymentMethodsOf(response.data.payment_methods);
  if (methods?.length === 0) {
    t.state.fixedReply = NO_METHODS_MESSAGE;
    return SENT;
  }
  const plain = renderQuoteSummary(response.data, address, pickup ? t.estimatedMinutes ?? null : null, localAddressOf(t), notAvailable);
  // Con un resumen previo, un faltante u otra cantidad, el total difiere porque cambió el pedido y no los precios.
  const units = (rows: readonly { qty: number }[]): number => rows.reduce((n, r) => n + r.qty, 0);
  const sameOrder = siteOrder.order !== null && !siteOrder.quotedBefore && !notAvailable?.length && units(siteOrder.order.lines) === units(items);
  const rendered = plain && (sameOrder ? withPriceNotice(plain, siteOrder.order?.total, response.data.subtotal) : plain);
  const [only] = methods ?? [];
  const single = methods?.length === 1 ? only : undefined;
  // «efectivo» dicho antes del primer resumen: no se le vuelve a preguntar.
  const early = paymentChoice(t.inboundText) ?? siteOrder.payment;
  const chosen = early && (!methods || methods.includes(early)) ? early : null;
  const summary = !rendered || coversAll(rendered) ? rendered
    : single ? summaryForOnlyMethod(rendered, single, requestedPayment(t.inboundText))
    : chosen ? renderFinalSummary(rendered, chosen)
    : rendered;
  t.state.fixedReply = summary ?? ORDER_REPLIES.invalidQuote;
  const total = response.data.total;
  return summary
    ? { ok: true, total_text: typeof total === "number" ? money(total) : undefined, note: "El resumen con el total ya se le envía al cliente. No lo repitas ni lo cambies." }
    : SENT;
}

/** Compuertas de `confirm`: (b) sin cotización en este turno, (c) afirmación literal, (e) el cliente vio el resumen. */
function confirmGate(t: OrderTurn): string | null {
  if (t.state.quoted) return "En este mismo turno se cotizó: esperá a que el cliente responda SÍ al resumen.";
  if (t.hasAudio || !isAffirmation(t.inboundText, "confirm")) return "El último mensaje del cliente no es una confirmación literal (SÍ, dale, ok...). Pedile que responda SÍ al resumen.";
  const pending = pendingOperation(t.lastBotMessage);
  if (pending === "pay") {
    // Vio el resumen pero todavía no eligió cómo paga: se pregunta (con plantilla) antes del resumen final.
    t.state.fixedReply = PAYMENT_QUESTION;
    return "El cliente todavía no eligió la forma de pago: se le preguntó.";
  }
  if (pending !== "confirm") {
    // Ya tiene el link de pago: no hay nada que confirmar ni que empezar de nuevo; el modelo responde su mensaje.
    if (t.recentPayment) return "El cliente ya recibió el link de pago: no confirmes nada. Respondé su mensaje con calidez; si pregunta por el pedido o dice que pagó, decile que apenas se acredite sale.";
    // Un SÍ suelto sin resumen a la vista no deja al cliente en un callejón: se le pide empezar de nuevo.
    t.state.fixedReply = ORDER_REPLIES.startOver;
    return "El cliente todavía no vio un resumen para confirmar.";
  }
  return null;
}

export async function runConfirm(t: OrderTurn, args: unknown): Promise<unknown> {
  if (!ownKeys(args, ["payment_method", "notes"])) return { ok: false, error: "Argumentos inválidos." };
  const method = args.payment_method;
  if (method !== "Mercado Pago" && method !== "Efectivo") {
    t.state.fixedReply = ORDER_REPLIES.mpOnly;
    return SENT;
  }
  const gate = confirmGate(t);
  if (gate) return { ok: false, error: gate };
  // La forma de pago es la del resumen final que el cliente vio y aceptó, no la que elija el modelo.
  const chosen = chosenPayment(t.lastBotMessage);
  if (!chosen) return { ok: false, error: "El cliente todavía no eligió la forma de pago: preguntale si paga en efectivo o con Mercado Pago." };
  if (chosen !== method) return { ok: false, error: `El cliente eligió ${chosen}: usá esa forma de pago.` };
  const notes = typeof args.notes === "string" && args.notes.trim() ? { notes: args.notes.trim().slice(0, 300) } : {};
  const response = await t.client.confirm({ ...common(t), payment_method: method, ...notes });
  return handleConfirm(t, response);
}

async function handleConfirm(t: OrderTurn, response: OrderResponse): Promise<unknown> {
  if (!response.ok) return fail(t, response, "confirm");
  // Efectivo: el servidor ya creó el pedido (Recibidos) y devuelve su número.
  if (typeof response.data.order_code === "string") {
    const total = response.data.total;
    const pickup = response.data.fulfillment === "pickup" || isPickupSummary(t.lastBotMessage);
    const scheduledText = typeof response.data.scheduled_text === "string" ? response.data.scheduled_text : undefined;
    t.state.confirmed = true;
    t.state.fixedReply = renderCashConfirmation(response.data.order_code, isNum(total) ? total : null, t.estimatedMinutes ?? null, pickup, localAddressOf(t), scheduledText, coveredBy(t.lastBotMessage));
    return { ok: true, note: "La confirmación del pedido ya se le envía al cliente. No la repitas." };
  }
  const { awaiting_payment: awaiting, payment_url: raw, total } = response.data;
  // El link es el del servidor (normalizado por URL), y solo si es https de Mercado Pago.
  const url = typeof raw === "string" ? trustedPaymentUrl(raw) : null;
  if (awaiting !== true || !url) {
    t.state.fixedReply = ORDER_REPLIES.unavailable;
    return SENT;
  }
  t.state.confirmed = true;
  t.state.fixedReply = renderPaymentMessage(url, isNum(total) ? total : null, typeof response.data.scheduled_text === "string" ? response.data.scheduled_text : undefined);
  return { ok: true, note: "El link de pago ya se le envía al cliente. No lo repitas." };
}

/** Camino determinista: el cliente respondió SÍ al resumen. */
export const confirmAfterSummary = (t: OrderTurn): Promise<unknown> => runConfirm(t, { payment_method: chosenPayment(t.lastBotMessage) ?? "" });

export async function runCancel(t: OrderTurn, args: unknown): Promise<unknown> {
  if (!ownKeys(args, ["confirmed"])) return { ok: false, error: "Argumentos inválidos." };
  const asked = pendingOperation(t.lastBotMessage) === "cancel";
  const confirmedNow = asked && !t.hasAudio && isAffirmation(t.inboundText, "cancel") && args.confirmed === true;
  if (!confirmedNow) {
    // Antes de preguntar se mira el pedido: sin pedido, cancelado o ya en preparación no tiene sentido preguntar.
    const blocked = await cancelPrecheck(t);
    if (blocked) return blocked;
    // Primero se pregunta con plantilla fija; recién el mensaje siguiente del cliente puede cancelar.
    t.state.fixedReply = CANCEL_PROMPT;
    return { ok: false, note: "Se le preguntó al cliente si confirma la cancelación. Esperá su respuesta." };
  }
  const response = await t.client.cancel({ ...common(t), confirmed: true });
  if (!response.ok) {
    // Solo había un resumen sin confirmar: no había pedido que cancelar, se descarta sin derivar.
    if (t.recentQuote && response.code === "rejected" && /no encontr/i.test(response.error)) {
      t.state.fixedReply = ORDER_REPLIES.draftDropped;
      return SENT;
    }
    return fail(t, response, "cancel");
  }
  // Solo con un pago acreditado de verdad (paid === true) la devolución la maneja una persona (el bot nunca promete
  // reembolsos). Pago pendiente cancelado: no se cobró nada. Efectivo o sin pago: cancelación normal, sin derivar.
  if (response.data.paid === true) return handOff(t, ORDER_REPLIES.cancelledPaid);
  t.state.fixedReply = typeof response.data.note === "string" ? ORDER_REPLIES.cancelledUnpaid : ORDER_REPLIES.cancelledCash;
  return { ok: true, note: "Ya se le avisó al cliente que el pedido quedó cancelado." };
}

/** Estados de un pedido ya hecho que todavía se pueden cancelar desde el bot (el servidor igual lo valida). */
const CANCELLABLE = /^(recibid|cotizad|esperando|pendiente)/i;

/** Mira el pedido antes de preguntar si cancela. Devuelve la respuesta ya armada cuando no hay nada que preguntar. */
async function cancelPrecheck(t: OrderTurn): Promise<typeof SENT | null> {
  const response = await t.client.status(common(t)).catch(() => null);
  if (!response?.ok) return null; // Sin estado (red, piloto): se pregunta igual y el servidor decide.
  const data = response.data;
  if (data.found === false) {
    // Solo había un resumen sin confirmar: no hay nada que cancelar ni cobrar, se descarta sin derivar.
    if (t.recentQuote) {
      t.state.fixedReply = ORDER_REPLIES.draftDropped;
      return SENT;
    }
    return handOff(t, ORDER_REPLIES.noOrderHandoff);
  }
  if (data.awaiting_payment === true || typeof data.status !== "string") return null;
  if (/^cancel/i.test(data.status)) {
    t.state.fixedReply = ORDER_REPLIES.alreadyCancelled;
    return SENT;
  }
  if (CANCELLABLE.test(data.status)) return null;
  return handOff(t, `Tu pedido ya está "${oneLine(data.status, 40)}" y por acá no lo puedo cancelar. ${HANDOFF_SUFFIX}`);
}

/** Camino determinista: el cliente respondió SÍ a la pregunta de cancelación. */
export const cancelAfterPrompt = (t: OrderTurn): Promise<unknown> => runCancel(t, { confirmed: true });

/** ¿Este número está fuera del piloto (allowlist)? Chequeo barato, sin modelo. */
export async function isOutsidePilot(t: OrderTurn): Promise<boolean> {
  const response = await t.client.status(common(t));
  return !response.ok && response.code === "orders_disabled";
}

/** Señal para que `order_status` caiga al camino legacy (el teléfono no está en la allowlist de pedidos). */
export const LEGACY_STATUS = Symbol("legacy_status");

export async function runStatus(t: OrderTurn): Promise<unknown> {
  const response = await t.client.status(common(t));
  if (!response.ok && response.code === "orders_disabled") return LEGACY_STATUS;
  if (!response.ok) return fail(t, response, "status");
  return Object.fromEntries(Object.entries(response.data).filter(([key]) => key !== "ok"));
}

/** Cómo canjear puntos cuando este WhatsApp no tiene una cuenta vinculada: los puntos se acumulan igual y pasan a la cuenta al registrarse con el link (plantilla fija: el modelo no promete puntos). */
export async function accountRequiredReply(t: OrderTurn): Promise<string> {
  const signed = await t.signupLink?.().catch(() => null);
  const link = signed ?? `${t.appUrl.replace(/\/+$/, "")}/registro`;
  // Los puntos solo se pasan si el link trae el teléfono firmado y es un celular argentino: sin eso, no se promete.
  const joins = Boolean(signed) && arSenderTail(t.conversation.phone) !== null;
  return [
    `Para canjear puntos necesitás una cuenta con este WhatsApp vinculado. Tus compras igual van sumando puntos${joins ? ", y se pasan a tu cuenta cuando la creás con este link" : ""}.`,
    `Si todavía no tenés, creala acá: ${link}`,
    "Si ya tenés cuenta, entrá a tu perfil, pedí el código de vinculación y mandámelo así: «Vincular mi cuenta: CÓDIGO».",
    "Mientras tanto, si querés, armamos tu pedido sin canje.",
  ].join("\n");
}

/** Cuenta vinculada sin movimientos hace más de 180 días: hay que volver a vincular (el número pudo cambiar de dueño). Plantilla fija, con el ingreso al perfil y no el registro. */
export function relinkRequiredReply(t: OrderTurn): string {
  return [
    "Por seguridad, como pasaron más de 180 días sin movimientos en tu cuenta, tenés que volver a vincular este WhatsApp para usar tus puntos.",
    "Tus puntos siguen guardados.",
    `Entrá a tu perfil: ${t.appUrl.replace(/\/+$/, "")}/cliente/perfil, generá el código de vinculación y mandámelo así: «Vincular mi cuenta: CÓDIGO».`,
    "Mientras tanto, si querés, armamos tu pedido sin canje.",
  ].join("\n");
}

/** Respuesta de `get_points`: saldo y recompensas tal como las informa la app; null si la respuesta no tiene la forma esperada. */
export function renderPoints(data: Record<string, unknown>): string | null {
  const { points, tier, rewards, reserved } = data;
  if (!isNum(points) || !Array.isArray(rewards) || rewards.length === 0) return null;
  const rows: string[] = [];
  for (const r of rewards as Record<string, unknown>[]) {
    if (typeof r?.name !== "string" || typeof r.description !== "string" || !isNum(r.points_cost)) return null;
    const missing = Math.max(0, Math.round(r.points_cost) - Math.floor(points));
    rows.push(`• ${oneLine(r.name, 60)} (${Math.round(r.points_cost)} puntos): ${oneLine(r.description, 80)} — ${r.affordable === true ? "te alcanza ✅" : `te faltan ${missing}`}`);
  }
  const head = `${POINTS_MARKER} ${Math.floor(points)}${typeof tier === "string" && tier ? ` (nivel ${oneLine(tier, 20)})` : ""}`;
  const tail = rewards.some((r) => (r as Record<string, unknown>).affordable === true)
    ? "Para canjear uno, decime qué querés pedir y lo aplico en el resumen."
    : "Seguí sumando con cada pedido 😊";
  const held = isNum(reserved) && reserved > 0 ? [`Tenés ${Math.floor(reserved)} puntos reservados en un pago de Mercado Pago que todavía no se acreditó: no se pueden usar hasta entonces.`] : [];
  return [head, ...(held.length ? ["", ...held] : []), "", "Podés canjear:", ...rows, "", tail].join("\n");
}

/** `get_points`: el saldo sale de la app y el texto, de una plantilla; el modelo nunca lo escribe. */
export async function runPoints(t: OrderTurn): Promise<unknown> {
  if (!t.client.points) return { ok: false, error: "Los puntos no están disponibles por ahora." };
  const response = await t.client.points(common(t));
  if (!response.ok) {
    if (response.code === "account_required") {
      t.state.fixedReply = await accountRequiredReply(t);
      return SENT;
    }
    if (response.code === "relink_required") {
      t.state.fixedReply = relinkRequiredReply(t);
      return SENT;
    }
    return fail(t, response, "status");
  }
  const rendered = renderPoints(response.data);
  t.state.fixedReply = rendered ?? ORDER_REPLIES.unavailable;
  return rendered ? { ok: true, note: "El saldo y las recompensas ya se le envían al cliente. No los repitas ni agregues números." } : SENT;
}
