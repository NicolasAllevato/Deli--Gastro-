/**
 * Camino del pedido que armó el cliente en el sitio: lo procesa el código, sin modelo. Resuelve las líneas contra la app,
 * pregunta solo lo que tiene duda, cotiza con el servidor y manda el resumen final (el SÍ lo recibe el camino de siempre).
 * No guarda estado nuevo: el pedido y las respuestas se reconstruyen del historial del chat, pasando de nuevo por el filtro de seguridad.
 */
import { NO_METHODS_MESSAGE } from "../../../../src/lib/payments/methods.ts";
import { isFudoPromo, promoScheduleFromConfig, promoShownNow } from "../../../../src/lib/promos-schedule.ts";
import { esQueja } from "../../../../src/lib/reclamos/categoria.ts";
import { normalizeInbound } from "../guardrails.ts";
import { REPLIES } from "../bot/prompts.ts";
import { cleanOrderName } from "../bot/customer-name.ts";
import { stripLinks } from "../repo/short-address.ts";
import { isPureGreeting } from "../bot/greeting.ts";
import type { HistoryItem, MenuItem, OptionGroup, SiteLink } from "../repo/types.ts";
import type { OrderFailure } from "./client.ts";
import {
  CASH_MARKER, chosenPayment, disabledReply, ORDER_REPLIES, PAYMENT_LINK_MARKER, QUOTE_MARKER, common, coversAll, errorReply, fail, handOff, hasStreetNumber, isAffirmation, isAffirmativeReplyNoise, isOutsidePilot, isTransient, localAddressOf, money, normalizeAnswer, paymentChoice,
  paymentMethodsOf, renderFinalSummary, renderQuoteSummary, summaryForOnlyMethod, wantsPickup, withPriceNotice, type BotPaymentMethod, type OrderTurn,
} from "./flow.ts";
import { fold, nameWords, optionWords } from "./site-names.ts";
import type { SiteCatalog } from "./site-catalog.ts";
import { parseSiteOrder, type SiteOrder } from "./site-order.ts";
import { FILLER, isInstruction, ORDINAL_WORDS, parseReply, renderDoubts, renderSimpler, SITE_ASK_MARKER, SITE_REPEAT_MARKER, MAX_DOUBTS_PER_MESSAGE } from "./site-reply.ts";
import { applyPicks, buildPlan, choiceNotes, doubtsToAsk, pendingDoubts, planItems, skippedNames, type Doubt, type SitePlan } from "./site-resolve.ts";
import { asksPerson, isSafeJoined, isSafeSiteOrder, screenInbound, siteOrderSummary } from "./site-screen.ts";

export interface SiteFlowEnv {
  catalog: () => Promise<SiteCatalog | null>;
  /** `bot_max_units`: un pedido reconstruido del historial que lo pasa lo toma una persona. */
  maxUnits: number;
  /** Mensaje fijo de derivación por tope. */
  humanReply: string;
  now?: () => Date;
}

export const SITE_ZONE_MARKER = "Respondé RETIRO y armo";
export const SITE_FAILED = "No pude armar tu pedido por un problema nuestro. Ya le avisé a una persona del local para que lo tome y te escriba en breve.";
export const SITE_HANDOFF = "No logro entender bien cómo seguir con tu pedido, así que te paso con una persona del local para terminarlo juntos.";
const SITE_NOTHING = "No pude tomar ninguno de los productos del pedido. Te paso con una persona del local para armarlo juntos.";
const SITE_SPLIT = "Pediste varias unidades de una promo con gustos que no se reparten parejo entre ellas. Te paso con una persona del local para armarlo bien.";
const SITE_DAY_TAIL = "no está disponible en este día u horario. ¿Querés pedir otra cosa?";

// ---------- hilo del pedido (reconstruido del historial) ----------

type AskKind = "doubts" | "street" | "zone";
interface ThreadEvent {
  text: string;
  kind: AskKind;
  /** La pregunta que contestó era la versión simple (una sola duda). */
  single: boolean;
  /** Lo último que había dicho el bot era la pregunta del pedido. */
  direct: boolean;
}
export interface SiteThread {
  order: SiteOrder;
  events: ThreadEvent[];
  repeats: number;
  /** Lo último que el bot le preguntó; null = no hay una pregunta abierta de este pedido. */
  pending: AskKind | null;
  single: boolean;
  direct: boolean;
}

const newThread = (order: SiteOrder): SiteThread => ({ order, events: [], repeats: 0, pending: null, single: false, direct: false });

const withOutside = (order: SiteOrder, lines: readonly string[]): SiteOrder => ({ ...order, outside: [order.outside, ...lines].filter(Boolean).join("\n") });

const CLOSERS = [QUOTE_MARKER, CASH_MARKER, PAYMENT_LINK_MARKER, "Listo, dejamos", "Ya te está atendiendo", SITE_FAILED, SITE_HANDOFF, SITE_NOTHING, SITE_SPLIT, REPLIES.handoff];

function askKind(body: string): AskKind | null {
  if (body.startsWith(SITE_ASK_MARKER) || body.startsWith(SITE_REPEAT_MARKER)) {
    if (body.includes(ORDER_REPLIES.askStreetNumber)) return "street";
    return body.includes(SITE_ZONE_MARKER) ? "zone" : "doubts";
  }
  if (body.startsWith("Sobre tu pedido: ")) return "doubts";
  return body.includes(SITE_ZONE_MARKER) ? "zone" : null;
}

/**
 * El último pedido del sitio del historial que sigue abierto (sin resumen, confirmación ni derivación después) y lo que se le fue respondiendo.
 * Cada mensaje del cliente vuelve a pasar por el filtro: lo que no da ok se descarta y de las aclaraciones sospechosas solo se saca la nota.
 * Los mensajes seguidos sin respuesta del bot en el medio forman una sola respuesta.
 */
export function readSiteThread(history: readonly HistoryItem[], handoffReply: string = REPLIES.handoff): SiteThread | null {
  let thread = null as SiteThread | null;
  let joinable = false;
  // Mensajes del cliente que el bot todavía no contestó: la misma ráfaga que el pedido.
  let unanswered: string[] = [];
  for (const m of history) {
    if (m.direction === "in") {
      const screened = screenInbound(normalizeInbound(m.body));
      if (screened.inbound.verdict !== "ok") continue;
      const site = parseSiteOrder(normalizeInbound(screened.text));
      if (site) {
        if (isSafeSiteOrder(screened.text)) thread = newThread(withOutside(site, unanswered));
        joinable = false;
        continue;
      }
      unanswered = [...unanswered, screened.text];
      const open: SiteThread | null = thread;
      if (!open) continue;
      if (!open.pending) {
        thread = { ...open, order: withOutside(open.order, [screened.text]) };
        continue;
      }
      const last = open.events.at(-1);
      const events = joinable && last ? [...open.events.slice(0, -1), { ...last, text: `${last.text}\n${screened.text}` }] : [...open.events, { text: screened.text, kind: open.pending, single: open.single, direct: open.direct }];
      thread = { ...open, events };
      joinable = true;
      continue;
    }
    joinable = false;
    unanswered = [];
    if ([...CLOSERS, handoffReply].some((c) => m.body.startsWith(c)) || m.body.includes(SITE_DAY_TAIL)) {
      thread = null;
      continue;
    }
    const kind = askKind(m.body);
    const current: SiteThread | null = thread;
    if (current && kind) {
      const repeat = m.body.startsWith(SITE_REPEAT_MARKER);
      thread = { ...current, pending: kind, single: repeat, direct: true, repeats: current.repeats + (repeat ? 1 : 0) };
    } else if (current) thread = { ...current, direct: false };
  }
  return thread;
}

/** Los mensajes de este mismo turno ya están guardados: no forman parte del hilo que se reconstruye. */
const withoutTrailingInbound = (history: readonly HistoryItem[]): HistoryItem[] => {
  let end = history.length;
  while (end > 0 && history[end - 1]!.direction === "in") end--;
  return history.slice(0, end);
};

/** Pregunta u otro pedido de cambio: no es una respuesta a lo que se preguntó, se atiende por el camino de siempre. */
export function soundsLikeSideTalk(text: string): boolean {
  const f = text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  return /[?¿]/.test(text) || /\b(quiero|queria|necesito|dame|mandame|pedime|pedir|armame|cuanto|cuando|donde|como|tarda|demora|agreg|cambi|sac[aá]|quit|ademas|tambien|hora|abren|cierran|precio|cuesta)/.test(f) || f.split(/\s+/).length > 14;
}

const CANCEL = /^\s*(?:no,?\s+)?(?:cancel|anul|dej[aá]lo|olvid[aá]te|ya no quiero|no quiero (?:el )?pedido|no quiero nada)/i;
const cancels = (text: string): boolean => CANCEL.test(text.normalize("NFD").replace(/[̀-ͯ]/g, ""));

// ---------- estado del pedido en proceso ----------

const UNIT_WORD = "piso|depto|dpto|dto|departamento|casa|timbre|torre|lote|local";

/** «Thames 1234, piso: 8, depto: A» → «Thames 1234 piso 8 depto A»: el resumen solo reconoce el piso y el depto sin los dos puntos ni la coma de por medio. */
export function tidySiteAddress(address: string | null): string | null {
  if (!address) return null;
  return stripLinks(address).replace(new RegExp(`,\\s*(?=(?:${UNIT_WORD})\\b)`, "gi"), " ").replace(new RegExp(`\\b(${UNIT_WORD})\\s*:\\s*`, "gi"), "$1 ").replace(/\s+/g, " ").trim();
}

interface State {
  plan: SitePlan;
  address: string | null;
  pickup: boolean;
}

interface Applied {
  state: State;
  progressed: boolean;
  /** Lo que vino junto con la respuesta y no es parte de ella. */
  unused: string[];
}

const askedDoubts = (state: State, single: boolean): Doubt[] => doubtsToAsk(state.plan).slice(0, single ? 1 : MAX_DOUBTS_PER_MESSAGE);

const namesOption = (text: string, doubts: readonly Doubt[]): boolean => {
  const said = nameWords(text);
  return doubts.some((d) => (d.kind === "product" || d.kind === "options") && d.options.some((o) => [...optionWords(o.name)].some((w) => said.has(w))));
};

const ORDINAL = nameWords(ORDINAL_WORDS.join(" "));
const picksByPosition = (text: string): boolean => /\d/.test(text) || [...nameWords(text)].some((w) => ORDINAL.has(w));
const ANSWER_FILLER = nameWords([...FILLER, ...ORDINAL_WORDS, "nomas", "ver", "ah", "eh", "si", "dale", "ok", "bueno", "mejor", "cada", "ambas", "ambos", "con", "letra", "un", "uno", "una", "dos", "tres", "cuatro", "cinco", "seis"].join(" "));

/** Sacando números, letras de pregunta, relleno y palabras de las opciones no queda nada. */
function onlyAnswerWords(text: string, doubts: readonly Doubt[]): boolean {
  const offered = new Set(doubts.flatMap((d) => (d.kind === "product" || d.kind === "options" ? d.options.flatMap((o) => [...optionWords(o.name)]) : [])));
  return [...nameWords(text)].every((w) => /^x?\d+x?$/.test(w) || /^[a-f]$/.test(w) || ANSWER_FILLER.has(w) || offered.has(w));
}

/** Un número u ordinal sin nombrar una opción: si el bot habló de otra cosa después de preguntar, puede ser de esa otra cosa. */
const isBareNumber = (text: string, doubts: readonly Doubt[]): boolean => picksByPosition(text) && onlyAnswerWords(text, doubts) && !namesOption(text, doubts);

function applyDoubts(state: State, text: string, single: boolean, direct: boolean): Applied {
  const asked = askedDoubts(state, single);
  if (!direct && isBareNumber(text, asked)) return { state, progressed: false, unused: [] };
  const { answers, unused } = parseReply(text, asked);
  // De atrás para adelante: partir una línea en dos no corre las posiciones de las que siguen.
  const plan = [...answers].sort((a, b) => b.doubt.line - a.doubt.line).reduce((p, a) => applyPicks(p, a.doubt, a.value), state.plan);
  return { state: { ...state, plan }, progressed: answers.length > 0, unused };
}

const TIME_WORDS = /\b(minutos?|min|horas?|hs|llego|llegas|llegan|estoy|esquina)\b/i;
const ADDRESS_LEAD = /^\s*(?:(?:es|la direcci[oó]n es|mi direcci[oó]n es|mand[aá]lo a|mand[aá]la a|mand[aá]melo a|mand[aá]me a|enviamelo a|en|es en)\s+)+/i;
/** Las calles con fecha («9 de Julio 1200») son las únicas que pueden empezar con un número: «3 de pollo y 2» no es una calle. */
const STREET = /^(?:\d{1,2}\s+de\s+(?=enero|febrero|marzo|abril|mayo|junio|julio|agosto|sep?tiembre|octubre|noviembre|diciembre))?\p{L}[\p{L}\p{M}\s.'-]*\s\d{1,5}\b/iu;
/** «al», «la altura es», «nro.»: lo que se dice antes de la altura y no es una calle. */
const NUMBER_WORDS = "(?:(?:es|la|al|el|a|del|altura|n[uú]mero|nro)\\b[.:]?|n[°º])\\s*";
const ONLY_NUMBER = new RegExp(`^(?:${NUMBER_WORDS})+\\d`, "i");
/** Arranques de pedido, pago o cambio: con un número atrás no son una calle. Verbo completo, por «Sacachispas» o «Sumaca». */
const NOT_STREET = /^(?:(?:y|ah|eh|che|no|ok|dale|bueno|tambien)[\s,]+)*(?:agreg(?:a|ar|ame|ale|uen)|suma|sumar|sumame|sumale|saca|sacar|sacame|sacale|quita|quitar|quitame|quitale|pone|poneme|ponele|dame|quiero|queria|necesito|mejor|son|serian|pago|pagar|pagas|tengo|llevo|pido|pedime|cambia|cambiar|cambiame|con)(?![a-zñ])/;
/** «con 2 cocas» adentro de la frase: un número chico seguido de una cosa. Las alturas de una o dos cifras van solas o con piso. */
const QUANTITY = /\s\d{1,2}\s+(?!(?:piso|depto|dpto|dto|departamento|timbre|torre|lote|casa|local|entre|esq|nro)\b)[a-zñ]{3,}/;
const CHANGE_INSIDE = /\b(?:agreg\w+|sumale|sumame|quiero)\b|\b(?:a|para|tipo|desde|hasta) las? \d/;

/** «si, Thames 1234», «Perdón, …»: la muletilla solo se saca si la separa una puntuación. */
const COURTESY_LEAD = /^\s*(?:(?:s[ií]|dale|ok|perd[oó]n)\s*[,.;:!]+\s*)+/i;
const ARTICLE_BEFORE_DATE = /^el\s+(?=\d{1,2}\s+de\s+[a-z])/i;

/** «Thames1234», «Thames N° 1234» y «nro» quedan como «Thames 1234»; con menos de tres letras o una cifra no se toca («3B»). */
const spacedNumber = (text: string): string => text.replace(/(\p{L})\s+(?:n[°º]|nro\b\.?)\s*(?=\d)/giu, "$1 ").replace(/(\p{L}{3,})(?=\d{2,5}(?![\p{L}\d]))/gu, "$1 ");

/** La esquina que sigue a la altura es parte de la dirección; «estoy en la esquina» no. */
const CORNER = /(\d)\s+(?:esquina|esq\.?)\s+/gi;

/** Una dirección con calle y altura escrita en el mensaje («es Santa Fe 1234», «mandalo a Thames 500»); null si es otra cosa («llego en 30 minutos»). */
function newAddressOf(text: string): string | null {
  const stripped = spacedNumber(text.slice(0, 200).replace(COURTESY_LEAD, "").replace(ADDRESS_LEAD, "").replace(ARTICLE_BEFORE_DATE, "").trim());
  const folded = fold(stripped);
  if (TIME_WORDS.test(stripped.replace(CORNER, "$1 ")) || ONLY_NUMBER.test(stripped) || /[?¿]/.test(stripped) || !STREET.test(stripped) || NOT_STREET.test(folded) || QUANTITY.test(folded) || CHANGE_INSIDE.test(folded)) return null;
  return tidySiteAddress(stripped);
}

/** Separa «Thames 1234 y agregá 1 coca»: se corta solo donde lo que sigue es claramente otra cosa («y Costa Rica» es la esquina). */
function splitTail(line: string): { head: string; tail: string[] } {
  for (const cut of line.matchAll(/\s*[,;]\s*|\.\s+|\s+y\s+|\s+(?=pero\s)/gi)) {
    const rest = line.slice(cut.index + cut[0].length).trim();
    if (isInstruction(rest)) return { head: line.slice(0, cut.index).trim(), tail: [rest] };
  }
  return { head: line.trim(), tail: [] };
}

const nothingApplied = (state: State): Applied => ({ state, progressed: false, unused: [] });

/** El primer renglón que sirve como dirección; el resto del mensaje queda sin usar. */
function applyAddress(state: State, text: string, read: (head: string) => State | null): Applied {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  for (const [at, line] of lines.entries()) {
    const { head, tail } = splitTail(line);
    const next = read(head);
    if (next) return { state: next, progressed: true, unused: [...lines.slice(0, at), ...tail, ...lines.slice(at + 1)] };
  }
  return nothingApplied(state);
}

function applyPickup(state: State, text: string): Applied {
  const parts = text.split(/[,;\n]+|\s+y\s+/i).map((p) => p.trim()).filter(Boolean);
  return { state: { ...state, pickup: true }, progressed: true, unused: parts.filter((p) => !wantsPickup(p)) };
}

function readStreet(state: State, text: string): State | null {
  const bare = new RegExp(`^\\s*(?:${NUMBER_WORDS})*(\\d{1,5})\\s*(?:,\\s*)?((?:piso|depto|dpto|dto|departamento)\\b.*)?$`, "i").exec(text.trim().slice(0, 200));
  if (bare && state.address) {
    // La altura va pegada a la calle, antes del piso o el depto.
    const split = new RegExp(`^(.*?)((?:\\s+(?:${UNIT_WORD})\\b.*)?)$`, "i").exec(state.address);
    const unit = bare[2] ? ` ${tidySiteAddress(bare[2])}` : "";
    const address = split ? `${split[1]} ${bare[1]}${split[2] || unit}` : null;
    if (address && hasStreetNumber(address)) return { ...state, address: tidySiteAddress(address) };
  }
  const full = newAddressOf(text);
  return full ? { ...state, address: full } : null;
}

const applyStreet = (state: State, text: string): Applied => (wantsPickup(text) ? applyPickup(state, text) : applyAddress(state, text, (head) => readStreet(state, head)));

function applyZone(state: State, text: string): Applied {
  if (wantsPickup(text)) return applyPickup(state, text);
  return applyAddress(state, text, (head) => {
    const full = newAddressOf(head);
    return full ? { ...state, address: full, pickup: false } : null;
  });
}

function applyEvent(state: State, event: ThreadEvent): Applied {
  if (event.kind === "doubts") return applyDoubts(state, event.text, event.single, event.direct);
  return event.kind === "street" ? applyStreet(state, event.text) : applyZone(state, event.text);
}

interface Loaded {
  menu: MenuItem[];
  groups: Record<string, OptionGroup>;
  links: SiteLink[];
  catalog: SiteCatalog | null;
  unavailableToday: (m: MenuItem) => boolean;
}

async function load(t: OrderTurn, env: SiteFlowEnv): Promise<Loaded | null> {
  const [menu, groups, links, catalog, config] = await Promise.all([
    t.repo.menu().catch(() => null),
    Promise.resolve(t.repo.optionGroups?.()).catch(() => ({})),
    Promise.resolve(t.repo.siteLinks?.()).catch(() => []),
    env.catalog().catch(() => null),
    t.repo.config().catch(() => ({}) as Record<string, unknown>),
  ]);
  if (!menu || menu.length === 0) return null;
  const schedule = promoScheduleFromConfig(config);
  const now = (env.now ?? (() => new Date()))();
  const unavailableToday = (m: MenuItem): boolean => isFudoPromo({ name: m.name, category: m.category }) && Boolean(schedule[m.id]) && !promoShownNow({ id: m.id, name: m.name }, schedule, "bot", now);
  return { menu, groups: groups ?? {}, links: links ?? [], catalog, unavailableToday };
}

// ---------- cotización y resumen ----------

/** Radio (km) hasta donde el envío no se cobra: el de la zona sin cargo, o el del local si no hay zonas. */
async function freeRadiusKm(t: OrderTurn): Promise<number | null> {
  const zones = await t.repo.zones().catch(() => []);
  const free = zones.filter((z) => z.fee === 0 && (z.radiusKm ?? 0) > 0).map((z) => z.radiusKm as number);
  if (free.length > 0) return Math.max(...free);
  if (zones.length > 0) return null;
  const config = await t.repo.config().catch(() => ({}) as Record<string, unknown>);
  const km = Number(config.radio_delivery_km);
  return Number.isFinite(km) && km > 0 ? km : null;
}

const kmText = (km: number): string => (Number.isInteger(km) ? String(km) : String(Math.round(km * 10) / 10).replace(".", ","));

/** El envío tiene cargo: se avisa arriba del total, con cuánto pasa el total, para que el cliente lo reconfirme. */
function feeNotice(summary: string, fee: number, total: number, km: number | null): string {
  const where = km ? `Tu dirección queda a más de ${kmText(km)} km: el envío cuesta` : "El envío a tu dirección cuesta";
  const notice = `${where} ${money(fee)}. El total pasa de ${money(total - fee)} a ${money(total)}.`;
  const without = summary.replace(/\n\nTu dirección está fuera de la zona de envío gratis:[^\n]*/, "");
  return without.replace(/^\*Total: /m, () => `${notice}\n*Total: `);
}

function outOfReach(t: OrderTurn, failure: OrderFailure): string {
  const why = failure.code === "pickup_only" ? failure.error : errorReply(failure, { appUrl: t.appUrl, hours: t.hours, localAddress: localAddressOf(t) });
  return `${why} ¿Querés retirarlo en el local (${localAddressOf(t)})? ${SITE_ZONE_MARKER} el mismo pedido.`;
}

/** Lleva la marca de zona: la respuesta (otra dirección o RETIRO) se lee igual que cuando no llegamos. */
const addressNotFound = (address: string | null): string =>
  `No encontré la dirección «${clip(address ?? "", MAX_EXTRA)}». ¿Me la pasás con calle, altura y barrio? Por ejemplo: «Thames 1234, Palermo». Si preferís pasar a buscarlo: ${SITE_ZONE_MARKER} el mismo pedido.`;

const MAX_EXTRA = 120;

const MAX_EXTRA_TOTAL = 300;

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max).trim()}…` : text);

/** Lo que el cliente escribió y no es parte del pedido: un renglón, sin links ni formato. */
function extraText(outside: string): string {
  const kept = outside
    .split("\n")
    .map((l) => l.replace(/https?:\/\/\S+|www\.\S+/gi, " ").replace(/[*_~`«»\p{Cc}]/gu, " ").replace(/\s+/g, " ").trim())
    .filter((l) => l && !isPureGreeting(l))
    .map((l) => clip(l, MAX_EXTRA));
  return clip(kept.join(" "), MAX_EXTRA_TOTAL);
}

const sameOrder = (a: SiteOrder, b: SiteOrder): boolean =>
  JSON.stringify([a.lines, a.fulfillment, a.address, a.payment, a.name, a.notes]) === JSON.stringify([b.lines, b.fulfillment, b.address, b.payment, b.name, b.notes]);

const REPEATS_PICKUP = /^(?:(?:si|dale|es|para|por) )*(?:(?:lo |la )?(?:retiro|retirar|busco|paso a buscar|voy a buscar|voy a retirar)|take ?away|para llevar)(?: (?:en|por) el local)?(?: (?:por favor|porfa|gracias))?$/;
const REPEATS_DELIVERY = /^(?:(?:si|dale|es|para|por|con) )*(?:delivery|envio|envio a domicilio|a domicilio)(?: (?:por favor|porfa|gracias))?$/;

/** «pago en efectivo» con el resumen ya en Efectivo (o «delivery» en un envío) no agrega nada que anotar. */
function repeatsSummary(line: string, summary: string, pickup: boolean): boolean {
  const paid = paymentChoice(line);
  if (paid) return paid === chosenPayment(summary);
  return (pickup ? REPEATS_PICKUP : REPEATS_DELIVERY).test(normalizeAnswer(line));
}

/** Avisos que van en el resumen, antes del pedido de SÍ: el texto que llegó junto al pedido y el pedido anterior que se descartó. */
function withNotices(summary: string, order: SiteOrder, pickup: boolean): string {
  const said = order.outside.split("\n").filter((l) => !repeatsSummary(l, summary, pickup)).join("\n");
  const extra = isSafeJoined(`${siteOrderSummary(order)}\n${order.outside}`) ? extraText(said) : "";
  const notices = [
    ...(order.replaces && !sameOrder(order, order.replaces) ? ["Me llegaron dos pedidos del sitio juntos: tomé el último. Si querés el otro, decímelo."] : []),
    ...(extra ? [`También me escribiste: «${extra}». Eso todavía no está en el pedido: si lo querés, decímelo antes de confirmar.`] : []),
  ];
  if (notices.length === 0 || !summary.startsWith(QUOTE_MARKER)) return summary;
  const lines = summary.split("\n");
  return [...lines.slice(0, -1), ...notices, lines.at(-1)!].join("\n");
}

async function quoteSite(t: OrderTurn, state: State, order: SiteOrder): Promise<void> {
  const items = planItems(state.plan);
  if (items.length === 0) {
    await handOff(t, SITE_NOTHING);
    return;
  }
  const notes = [choiceNotes(state.plan), order.notes].filter(Boolean).join(" · ").slice(0, 300);
  const name = cleanOrderName(order.name);
  const body = {
    ...common(t), items,
    ...(state.pickup ? { fulfillment: "pickup" as const } : { address: state.address ?? "" }),
    ...(notes ? { notes } : {}),
    ...(name ? { customer_name: name } : {}),
    site_order: { ...(order.number ? { number: order.number } : {}) },
  };
  let response = await t.client.quote(body);
  if (!response.ok && isTransient(response)) response = await t.client.quote(body);
  if (!response.ok) {
    if (response.code === "out_of_zone" || response.code === "pickup_only") t.state.fixedReply = outOfReach(t, response);
    else if (response.code === "address_not_found") t.state.fixedReply = addressNotFound(state.address);
    else if (isTransient(response) || response.code === "rejected") await handOff(t, SITE_FAILED);
    else await fail(t, response, "quote");
    return;
  }
  const methods = paymentMethodsOf(response.data.payment_methods);
  if (methods?.length === 0) {
    t.state.fixedReply = NO_METHODS_MESSAGE;
    return;
  }
  const skipped = skippedNames(state.plan);
  const rendered = renderQuoteSummary(response.data, state.address ?? undefined, state.pickup ? t.estimatedMinutes ?? null : null, localAddressOf(t), skipped);
  const fee = typeof response.data.delivery_fee === "number" ? response.data.delivery_fee : 0;
  const total = typeof response.data.total === "number" ? response.data.total : 0;
  const priced = rendered && skipped.length === 0 && state.plan.lines.length === order.lines.length ? withPriceNotice(rendered, order.total, response.data.subtotal) : rendered;
  const noticed = priced && !state.pickup && fee > 0 ? feeNotice(priced, fee, total, await freeRadiusKm(t)) : priced;
  const [only] = methods ?? [];
  const single = methods?.length === 1 ? only : undefined;
  const chosen: BotPaymentMethod | null = order.payment && (!methods || methods.includes(order.payment)) ? order.payment : null;
  t.state.quoted = true;
  const summary = !noticed || coversAll(noticed) ? noticed
    : single ? summaryForOnlyMethod(noticed, single, order.payment)
    : chosen ? renderFinalSummary(noticed, chosen)
    : noticed;
  t.state.fixedReply = summary ? withNotices(summary, order, state.pickup) : null;
  if (!t.state.fixedReply) await handOff(t, SITE_FAILED);
}

// ---------- el turno ----------

export type SiteTurnResult = "reply" | "skip";

const unitsOf = (order: SiteOrder): number => order.lines.reduce((n, l) => n + l.qty, 0);

/** ¿El mensaje parece un intento de contestar lo que se preguntó (un número, una opción nombrada, «retiro»)? Si no, es otro tema. */
function looksLikeAnswer(text: string, state: State, kind: AskKind, single: boolean): boolean {
  if (wantsPickup(text)) return true;
  const asked = kind === "doubts" ? askedDoubts(state, single) : [];
  if (picksByPosition(text)) return !TIME_WORDS.test(text) && onlyAnswerWords(text, asked);
  return namesOption(text, asked);
}

const QUESTION_START = /^(?:y )?(?:cuanto|cuando|donde|como|que hora|tienen|tenes|hay|hacen|aceptan|puedo|se puede)\b/;

/** Un renglón que no contestó nada y que el cliente daría por anotado. Las preguntas ya las contestó el modelo. */
function worthNoting(line: string, state: State, event: ThreadEvent): boolean {
  const folded = fold(line);
  if (!/[a-zñ]{2}/.test(folded) || /[?¿]/.test(line) || QUESTION_START.test(folded) || /^no (?:entiendo|se)\b/.test(folded)) return false;
  if (isAffirmation(line) || isAffirmativeReplyNoise(line) || cancels(line) || asksPerson(line)) return false;
  return !looksLikeAnswer(line, state, event.kind, event.single);
}

const NOTICE_FILLER = nameWords("no pasa nada hay problema drama importa te preocupes segui seguimos seguime sigamos continua continuar adelante igual listo resto pedido mandalo manda nomas asi mismo esta bien todo claro obvio okey sip sii gracias porfa porfis por favor perfecto genial joya che de una con lo retiro");

/** Algo más que relleno, números u opciones ofrecidas. */
function saysSomething(fragment: string, doubts: readonly Doubt[]): boolean {
  if (!/[a-zñ]{2}/.test(fold(fragment))) return false;
  const rest = [...nameWords(fragment)].filter((w) => !NOTICE_FILLER.has(w)).join(" ");
  return rest !== "" && !onlyAnswerWords(rest, doubts);
}

/** Lo que hay que anotar de un mensaje: lo que sobró de una respuesta o, si no contestó nada, sus renglones. */
function unusedText(state: State, event: ThreadEvent): string[] {
  const applied = applyEvent(state, event);
  if (applied.progressed) {
    const asked = event.kind === "doubts" ? askedDoubts(state, event.single) : [];
    return applied.unused.map((f) => f.replace(/^y\s+/i, "")).filter((f) => saysSomething(f, asked));
  }
  return event.text.split("\n").map((l) => l.trim()).filter((l) => l && worthNoting(l, state, event));
}

/** ¿Queda algo por preguntar de ese tipo? Sin pregunta abierta, un mensaje cualquiera no es una respuesta: nunca se deriva por eso. */
function hasOpenQuestion(state: State, kind: AskKind): boolean {
  if (kind === "doubts") return doubtsToAsk(state.plan).length > 0;
  if (kind === "street") return !state.pickup && (!state.address || !hasStreetNumber(state.address));
  return true;
}

/**
 * Atiende el pedido del sitio de este turno (`fresh`) o la respuesta del cliente a una pregunta abierta de ese pedido.
 * Deja el mensaje en `t.state.fixedReply`; devuelve «skip» si el mensaje no es de este pedido (una pregunta, un cambio, una queja, otro tema):
 * sigue el camino de siempre y el pedido queda esperando su respuesta.
 */
export async function runSiteTurn(t: OrderTurn, env: SiteFlowEnv, text: string, history: readonly HistoryItem[]): Promise<SiteTurnResult> {
  const fresh = parseSiteOrder(normalizeInbound(text));
  const thread: SiteThread | null = fresh ? newThread(fresh) : readSiteThread(withoutTrailingInbound(history), env.humanReply);
  if (!thread || (!fresh && thread.pending === null)) return "skip";
  if (!fresh) {
    // El pedido reconstruido pasa las mismas compuertas que uno nuevo: piloto y tope de unidades.
    if (await isOutsidePilot(t)) {
      t.state.fixedReply = disabledReply(t.appUrl);
      return "reply";
    }
    if (unitsOf(thread.order) > env.maxUnits) {
      await handOff(t, env.humanReply);
      return "reply";
    }
  }
  const loaded = await load(t, env);
  if (!loaded) {
    await handOff(t, SITE_FAILED);
    return "reply";
  }
  let state: State = {
    plan: buildPlan(thread.order, loaded),
    address: thread.order.fulfillment === "pickup" ? null : tidySiteAddress(thread.order.address),
    pickup: thread.order.fulfillment === "pickup",
  };
  const notes: string[] = [];
  for (const event of thread.events) {
    notes.push(...unusedText(state, event));
    state = applyEvent(state, event).state;
  }

  if (!fresh) {
    const kind = thread.pending!;
    const event: ThreadEvent = { text, kind, single: thread.single, direct: thread.direct };
    const applied = applyEvent(state, event);
    if (!applied.progressed) {
      if (cancels(text)) {
        t.state.fixedReply = ORDER_REPLIES.draftDropped;
        return "reply";
      }
      if (asksPerson(text) || esQueja(text) || soundsLikeSideTalk(text) || !hasOpenQuestion(state, kind)) return "skip";
      // Un «dale» justo después de la pregunta no contesta nada: se la vuelve a mostrar.
      const nodding = thread.direct && isAffirmation(text);
      if (!nodding && !looksLikeAnswer(text, state, kind, thread.single)) return "skip";
      if (nodding || !thread.direct) askAgain(t, state, kind);
      else await repeatOrHandOff(t, thread, state, kind);
      return "reply";
    }
    notes.push(...unusedText(state, event));
    state = applied.state;
  }

  if (state.plan.cancelled) {
    t.state.fixedReply = ORDER_REPLIES.draftDropped;
    return "reply";
  }
  const alive = state.plan.lines.filter((l) => !l.skipped);
  const blocked = alive.filter((l) => l.dayBlocked);
  if (blocked.length > 0 && blocked.length === alive.length) {
    t.state.fixedReply = `Sobre tu pedido: «${blocked[0]!.site.name.replace(/https?:\/\/\S+|[*_~`]/g, "").replace(/\s+/g, " ").trim().slice(0, 60)}» ${SITE_DAY_TAIL}`;
    return "reply";
  }
  if (pendingDoubts(state.plan).some((d) => d.kind === "split")) {
    await handOff(t, SITE_SPLIT);
    return "reply";
  }
  const toAsk = doubtsToAsk(state.plan);
  if (toAsk.length > 0) {
    t.state.fixedReply = renderDoubts(toAsk);
    return "reply";
  }
  if (!state.pickup && (!state.address || !hasStreetNumber(state.address))) {
    t.state.fixedReply = `${SITE_ASK_MARKER}\n\n${ORDER_REPLIES.askStreetNumber}`;
    return "reply";
  }
  await quoteSite(t, state, withOutside(thread.order, notes));
  return "reply";
}

const zoneQuestion = `¿Querés retirarlo en el local? ${SITE_ZONE_MARKER} el mismo pedido.`;

/** La misma pregunta, sin contarla como un intento fallido. */
function askAgain(t: OrderTurn, state: State, kind: AskKind): void {
  if (kind === "street") t.state.fixedReply = `${SITE_ASK_MARKER}\n\n${ORDER_REPLIES.askStreetNumber}`;
  else if (kind === "zone") t.state.fixedReply = zoneQuestion;
  else t.state.fixedReply = renderDoubts(doubtsToAsk(state.plan));
}

/** El cliente intentó contestar y no se entiende: una vez más simple y, si vuelve a pasar, una persona. */
async function repeatOrHandOff(t: OrderTurn, thread: SiteThread, state: State, kind: AskKind): Promise<void> {
  if (thread.repeats >= 1) {
    await handOff(t, SITE_HANDOFF);
    return;
  }
  if (kind === "street") t.state.fixedReply = `${SITE_REPEAT_MARKER}\n\n${ORDER_REPLIES.askStreetNumber}`;
  else if (kind === "zone") t.state.fixedReply = `${SITE_REPEAT_MARKER}\n\n${zoneQuestion}`;
  else {
    const [first] = doubtsToAsk(state.plan) as Doubt[];
    t.state.fixedReply = first ? renderSimpler(first) : SITE_HANDOFF;
  }
}
