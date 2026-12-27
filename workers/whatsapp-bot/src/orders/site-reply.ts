/**
 * Preguntas y respuestas de las dudas del pedido del sitio. Las preguntas salen de una plantilla fija con los nombres de la app;
 * la respuesta se lee por código contra las opciones ofrecidas (número, nombre o mezcla). Puro: sin modelo, red ni base.
 */
import type { Doubt, Pick } from "./site-resolve.ts";
import { containsWords, fold, optionWords, sameWords } from "./site-names.ts";

export const SITE_ASK_MARKER = "Para armar tu pedido necesito que elijas:";
export const SITE_REPEAT_MARKER = "No te entendí. Probemos de a una:";
/** Encabezado de la única duda «no tenemos X»: no tiene nada que elegir, así que no usa el de las otras. */
export const SITE_MISSING_MARKER = "Sobre tu pedido: ";
/** Dudas por mensaje: más de eso se pregunta en la tanda siguiente. */
export const MAX_DOUBTS_PER_MESSAGE = 3;

const LETTERS = "ABCDEF";
/** Nombre del sitio listo para repetirlo al cliente: un renglón, sin links ni asteriscos, hasta 60 caracteres. */
export const safeName = (name: string): string =>
  name.replace(/https?:\/\/\S+|www\.\S+/gi, " ").replace(/[*_~`]/g, "").replace(/\s+/g, " ").trim().slice(0, 60).trim();

const numbered = (names: readonly string[]): string => names.map((n, i) => `${i + 1}) ${n}`).join(" ");

function question(d: Doubt): string {
  if (d.kind === "missing") return d.why === "day" ? `«${safeName(d.name)}» no está disponible en este día u horario. ¿Seguimos con el resto del pedido? Respondé SÍ o NO.` : `No tenemos «${safeName(d.name)}» por ahora. ¿Seguimos con el resto del pedido? Respondé SÍ o NO.`;
  if (d.kind === "split") return `No puedo repartir parejo los gustos de «${safeName(d.name)}».`;
  const names = numbered(d.options.map((o) => o.name));
  if (d.kind === "product") return `Para «${safeName(d.title)}»${d.need > 1 ? ` (elegí ${d.need})` : ""}: ${names}`;
  const included = d.included ? " (ya están incluidas en la promo, sin cargo)" : "";
  const dozen = d.docena ? "«Docena de empanadas» no es un gusto: son 12 empanadas. " : "";
  return `${dozen}Elegí ${d.need} ${/bebida/i.test(d.group) ? "bebidas" : d.group.toLowerCase()} para «${safeName(d.parent)}»${included}: ${names}`;
}

/** El mensaje con las dudas pendientes (hasta `MAX_DOUBTS_PER_MESSAGE`); con más de una, cada una lleva una letra. */
export function renderDoubts(doubts: readonly Doubt[]): string {
  const shown = doubts.slice(0, MAX_DOUBTS_PER_MESSAGE);
  const only = shown.length === 1 && doubts.length === 1 ? shown[0]! : null;
  if (only?.kind === "missing") return `${SITE_MISSING_MARKER}${question(only).replace(/^N/, "n")}`;
  const rows = shown.length === 1 ? [question(shown[0]!)] : shown.map((d, i) => `${LETTERS[i]}) ${question(d)}`);
  const footer = shown.length === 1
    ? shown[0]!.kind === "missing" ? [] : [many(shown[0]!) ? "Respondé con los números o los nombres, por ejemplo: «1 y 3» o «2 pepsi»." : "Respondé con el número o el nombre."]
    : ["Respondé con la letra y el número o el nombre, por ejemplo: «A 2, B 1»."];
  const more = doubts.length > shown.length ? ["Después te pregunto lo que falta."] : [];
  return [SITE_ASK_MARKER, "", ...rows, "", ...footer, ...more].join("\n").trimEnd();
}

/** Segundo intento: una sola duda, con un ejemplo. */
export function renderSimpler(doubt: Doubt): string {
  const example = doubt.kind === "missing" || doubt.kind === "split" ? "Respondé SÍ o NO." : many(doubt) ? "Respondé los números, por ejemplo: 1 y 3, o el nombre y la cantidad: 2 pepsi." : "Respondé solo el número, por ejemplo: 1";
  return [SITE_REPEAT_MARKER, "", question(doubt), "", example].join("\n");
}

// ---------- lectura de la respuesta ----------

export interface ReplyAnswer {
  doubt: Doubt;
  value: Pick[] | "yes" | "no";
}

const NUMBER_WORDS: Readonly<Record<string, number>> = { un: 1, una: 1, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6 };
export const FILLER: ReadonlySet<string> = new Set(["quiero", "dame", "poneme", "pone", "mandame", "opcion", "numero", "nro", "me", "la", "el", "lo", "los", "las", "de", "del", "porfa", "por", "favor", "gracias", "que", "sea", "sean", "seria", "es"]);
const PLAIN_WORDS = new Set(["comun", "normal", "clasica", "clasico", "tradicional"]);
const TWIST_WORDS = new Set(["zero", "black", "free", "light", "diet", "sin"]);
/** «no pasa nada», «no, dale»: el «no» es de cortesía y lo que se pide es seguir. */
const HARMLESS_NO = /^no(?:\s*,)?\s*(?:pasa nada|hay (?:ningun )?(?:problema|drama)|importa|te preocupes|(?=(?:dale|segui|sigamos|manda)))/;
const many = (d: Doubt): boolean => (d.kind === "product" || d.kind === "options") && d.need > 1;
const YES = /^(si|sii|sip|dale|ok|okey|seguimos|segui|seguime|continua|continuar|adelante|de una|igual|bueno|listo)\b/;
const NO = /^no\b(?!\s+(?:entiendo|se|estoy|tengo|sabria))|\bcancel|\banul|\bdejalo\b|\bolvidate\b/;

interface Hit {
  doubt: number;
  index: number;
  qty: number;
  /** El cliente escribió la cantidad («1 pepsi»): no se completa sola. */
  explicit: boolean;
}

function words(text: string): string[] {
  return fold(text).replace(/[^a-z0-9ñ\s]/g, " ").split(/\s+/).filter(Boolean);
}

function yesOrNo(folded: string): "yes" | "no" | null {
  const courtesy = HARMLESS_NO.exec(folded);
  if (!courtesy) return NO.test(folded) ? "no" : YES.test(folded) ? "yes" : null;
  const rest = folded.slice(courtesy[0].length).replace(/^[\s,.;:!]+/, "");
  if (/[?¿]/.test(rest)) return null;
  return /\bno\b|\bcancel|\banul/.test(rest) ? "no" : "yes";
}

/** `index: -1` = el nombre sirve para más de una opción. */
type NameMatch = { index: number; quality: 1 | 2 } | null;

const hasTwist = (words: ReadonlySet<string>): boolean => [...words].some((w) => TWIST_WORDS.has(w));

/** Opción que nombra el cliente: coincidencia exacta de palabras, o la más corta que las contiene, si es una sola. */
function matchName(query: readonly string[], options: readonly { name: string }[]): NameMatch {
  if (query.length === 0) return null;
  const plain = query.every((w) => PLAIN_WORDS.has(w));
  const q = optionWords(query.join(" "));
  const sets = options.map((o) => optionWords(o.name));
  if (plain) {
    const untwisted = sets.flatMap((s, i) => (hasTwist(s) ? [] : [i]));
    return untwisted.length === 1 ? { index: untwisted[0]!, quality: 1 } : null;
  }
  const exact = sets.flatMap((s, i) => (sameWords(s, q) ? [i] : []));
  if (exact.length > 0) return { index: exact.length === 1 ? exact[0]! : -1, quality: 2 };
  const part = sets.flatMap((s, i) => (containsWords(s, q) ? [{ i, size: s.size }] : []));
  if (part.length === 0) return null;
  const smallest = Math.min(...part.map((p) => p.size));
  const closest = part.filter((p) => p.size === smallest);
  const plainest = closest.length > 1 ? closest.filter((p) => !hasTwist(sets[p.i]!)) : closest;
  return { index: plainest.length === 1 ? plainest[0]!.i : -1, quality: 1 };
}

/** Posición de la opción que se muestra; -1 = la última. */
const ORDINALS: Readonly<Record<string, number>> = { primera: 0, primero: 0, segunda: 1, segundo: 1, tercera: 2, tercero: 2, cuarta: 3, cuarto: 3, quinta: 4, quinto: 4, sexta: 5, sexto: 5, ultima: -1, ultimo: -1 };
export const ORDINAL_WORDS: readonly string[] = Object.keys(ORDINALS);
const LEAD_NOISE: ReadonlySet<string> = new Set(["ok", "dale", "mejor"]);

function trimFiller(toks: readonly string[]): string[] {
  let out = [...toks];
  while (out.length > 0 && FILLER.has(out[0]!)) out = out.slice(1);
  while (out.length > 0 && FILLER.has(out[out.length - 1]!)) out = out.slice(0, -1);
  return out;
}

/** «ok la zero», «la 1 nomás» → sin la muletilla. */
function trimNoise(toks: readonly string[]): string[] {
  let out = [...toks];
  while (out.length > 0 && LEAD_NOISE.has(out[0]!)) out = trimFiller(out.slice(1));
  while (out.length > 0 && out[out.length - 1] === "nomas") out = trimFiller(out.slice(0, -1));
  return out;
}

function ordinalHit(word: string, scope: readonly number[], doubts: readonly Doubt[]): Hit[] | null {
  const at = ORDINALS[word];
  if (at === undefined || scope.length !== 1) return null;
  const d = doubts[scope[0]!]!;
  if (d.kind === "missing" || d.kind === "split") return null;
  const index = at < 0 ? d.options.length - 1 : at;
  return index < d.options.length ? [{ doubt: scope[0]!, index, qty: 1, explicit: false }] : null;
}

/** Un tramo («1 pepsi», «la 3», «zero»): sus aciertos, o null si no se entiende. */
function readPiece(piece: string, scope: readonly number[], doubts: readonly Doubt[], taken: readonly Hit[]): Hit[] | null {
  const toks = trimFiller(words(piece));
  // Primero tal cual: un nombre de opción con esas palabras gana sobre la muletilla.
  const whole = readTokens(toks, scope, doubts, taken);
  if (whole) return whole;
  const bare = trimNoise(toks);
  return bare.length < toks.length ? readTokens(bare, scope, doubts, taken) : null;
}

function readTokens(toks: readonly string[], scope: readonly number[], doubts: readonly Doubt[], taken: readonly Hit[]): Hit[] | null {
  if (toks.length === 0) return null;
  const first = toks[0]!;
  const qtyWord = /^\d{1,3}$/.test(first) ? Number(first) : NUMBER_WORDS[first] ?? (first === "ambas" || first === "ambos" ? -1 : null);
  const rest = qtyWord === null ? toks : toks.slice(1).filter((w, i) => !(i === 0 && w === "de"));
  if (rest[0] === "y") return null;
  if (qtyWord !== null && rest.length === 0) {
    // «3» solo: la opción número 3 (si hay una sola duda posible).
    if (qtyWord < 1 || !/^\d/.test(first) || scope.length !== 1) return null;
    const d = doubts[scope[0]!]!;
    return d.kind !== "missing" && d.kind !== "split" && qtyWord <= d.options.length ? [{ doubt: scope[0]!, index: qtyWord - 1, qty: 1, explicit: false }] : null;
  }
  const wanted = qtyWord === null || qtyWord < 0 ? 1 : qtyWord;
  const room = (di: number): number => (doubts[di] as Extract<Doubt, { options: unknown }>).need - taken.filter((h) => h.doubt === di).reduce((n, h) => n + h.qty, 0);
  const matches = scope.flatMap((di) => {
    const d = doubts[di]!;
    // Con varias dudas, una que ya está completa no compite por el nombre.
    if (d.kind === "missing" || d.kind === "split" || (scope.length > 1 && room(di) < wanted)) return [];
    const m = matchName(rest, d.options);
    return m ? [{ di, ...m }] : [];
  });
  const best = Math.max(0, ...matches.map((m) => m.quality));
  const top = matches.filter((m) => m.quality === best);
  if (top.length === 0) return qtyWord === null && rest.length === 1 ? ordinalHit(rest[0]!, scope, doubts) : null;
  // Ambiguo en la primera duda que lo nombra: no se pasa a la siguiente.
  if (top[0]!.index < 0) return null;
  const pick = top[0]!;
  const d = doubts[pick.di] as Extract<Doubt, { options: unknown }>;
  const qty = qtyWord === null ? 1 : qtyWord === -1 ? d.need : qtyWord;
  return qty > 0 ? [{ doubt: pick.di, index: pick.index, qty, explicit: qtyWord !== null }] : null;
}

/** Arranques que son un pedido o una indicación aparte, no una opción ni parte de una calle (sin tildes). */
const INSTRUCTION = /^(?:(?:y|pero|ah|eh)\s+)*(?:agreg\w*|suma(?:r|me|le)?|saca(?:r|me|le)?|quita(?:r|me|le)?|pone(?:me|le)?|toca(?:r|me|n)?|avisa\w*|llama(?:r|me|n)?|traeme|trae|dame|mandame|quiero|queria|necesito|sin|el timbre|timbre(?!\s*\d)|no anda|pago|por favor|porfa|gracias)(?![a-zñ])/;
export const isInstruction = (text: string): boolean => INSTRUCTION.test(fold(text).trim());

interface Read {
  hits: Hit[];
  /** Lo del tramo que no se tomó como respuesta. */
  unused: string[];
}

/** Un tramo puede traer varias opciones unidas con «y»: se prueba entero (por «jamón y queso») y, si no, partido. */
function readSegment(segment: string, scope: readonly number[], doubts: readonly Doubt[], taken: readonly Hit[]): Read {
  // Con una letra o una sola duda, un número suelto es la opción; sin letra y con varias dudas es ambiguo.
  const read = (piece: string, before: readonly Hit[]): Hit[] | null => {
    const hits = readPiece(piece, scope, doubts, before);
    return hits && (scope.length === 1 || hits.every((h) => matchedByName(h, piece))) ? hits : null;
  };
  const nothing: Read = { hits: [], unused: [segment] };
  const whole = read(segment, taken);
  if (whole) return { hits: whole, unused: [] };
  const parts = segment.split(/\s+y\s+|\s*\+\s*/i);
  const hits: Hit[] = [];
  const unused: string[] = [];
  let open = false;
  for (let at = 0; at < parts.length; ) {
    let end = parts.length;
    let found: Hit[] | null = null;
    for (; end > at && !found; end--) found = read(parts.slice(at, end).join(" y "), [...taken, ...hits]);
    if (found) {
      hits.push(...found);
      at = end + 1;
      open = false;
      continue;
    }
    if (open) unused[unused.length - 1] += ` y ${parts[at]}`;
    else unused.push(parts[at]!);
    open = true;
    at++;
  }
  // Solo se toma una parte si el resto es claramente otra cosa: «pepsi y fanta» no es elegir Pepsi.
  return hits.length > 0 && unused.every(isInstruction) ? { hits, unused } : nothing;
}

function mergePicks(hits: readonly Hit[]): Pick[] {
  const byIndex = new Map<number, number>();
  for (const h of hits) byIndex.set(h.index, (byIndex.get(h.index) ?? 0) + h.qty);
  return [...byIndex.entries()].map(([index, qty]) => ({ index, qty }));
}

/** Los tramos de una respuesta de SÍ o NO: cuáles sobran lo decide quien avisa. */
const yesNoParts = (body: string): string[] => body.split(/[,;\n]+|\s+y\s+/i).map((p) => p.trim()).filter(Boolean);

export interface Reply {
  answers: ReplyAnswer[];
  /** Tramos del mensaje que no se tomaron como respuesta. */
  unused: string[];
}

/**
 * Lee la respuesta contra las dudas que se mostraron (en ese orden). Devuelve solo las dudas que quedaron bien respondidas:
 * un nombre ambiguo, un número fuera de rango o cantidades que no suman lo pedido no se toman.
 */
export function parseReply(text: string, doubts: readonly Doubt[]): Reply {
  const body = text.trim();
  if (!body || body.length > 200 || doubts.length === 0) return { answers: [], unused: [] };
  const picking = doubts.flatMap((d, i) => (d.kind === "product" || d.kind === "options" ? [i] : []));
  const answers: ReplyAnswer[] = [];
  const folded = fold(body).trim();

  const missingAt = doubts.flatMap((d, i) => (d.kind === "missing" ? [i] : []));
  if (doubts.length === 1 && missingAt.length === 1) {
    const value = yesOrNo(folded);
    return { answers: value ? [{ doubt: doubts[0]!, value }] : [], unused: yesNoParts(body) };
  }
  // Varias preguntas de SÍ o NO y una respuesta sin letras: vale para todas.
  if (missingAt.length === doubts.length && !/(?:^|[,;\n]|\sy\s)\s*[a-f](?:\s*[).:\-]|\s+(?:si\b|no\b|dale\b))/.test(folded)) {
    const value = yesOrNo(folded);
    return { answers: value ? doubts.map((doubt) => ({ doubt, value })) : [], unused: yesNoParts(body) };
  }

  const hits: Hit[] = [];
  let letter: number | null = null;
  let segments = 0;
  const unused: string[] = [];
  for (const raw of body.split(/[,;\n]+|\s+y\s+(?=[a-f](?:\s*[).:\-]|\s+(?:s[ií]|no|dale)(?!\p{L})))/iu)) {
    let segment = raw.trim();
    if (!segment) continue;
    if (!isInstruction(segment)) segments++;
    const tagged = /^([a-f])(?:\s*[).:\-]\s*|\s+(?=\d|(?:s[ií]|no|dale)(?!\p{L})))(.*)$/iu.exec(segment);
    if (tagged && (doubts.length > 1 || tagged[1]!.toUpperCase() === "A") && LETTERS.indexOf(tagged[1]!.toUpperCase()) < doubts.length) {
      letter = LETTERS.indexOf(tagged[1]!.toUpperCase());
      segment = tagged[2]!.trim();
    }
    if (letter !== null && doubts[letter]!.kind === "missing") {
      const value = yesOrNo(fold(segment));
      if (value && !answers.some((a) => a.doubt === doubts[letter!])) answers.push({ doubt: doubts[letter]!, value });
      unused.push(...yesNoParts(segment));
      continue;
    }
    const scope = letter !== null ? [letter] : picking;
    const read = readSegment(segment, scope, doubts, hits);
    hits.push(...read.hits);
    unused.push(...read.unused);
  }

  for (const di of picking) {
    const mine = hits.filter((h) => h.doubt === di);
    const doubt = doubts[di] as Extract<Doubt, { options: unknown }>;
    if (mine.length === 0) continue;
    // Con una sola duda, un número o un nombre sueltos (sin cantidad escrita) valen para todas las unidades.
    const bareName = segments === 1 && mine.length === 1 && !mine[0]!.explicit && doubt.need > 1;
    const solo = bareName ? [{ ...mine[0]!, qty: doubt.need }] : mine;
    const picks = mergePicks(solo);
    if (picks.reduce((n, p) => n + p.qty, 0) === doubt.need) answers.push({ doubt, value: picks });
  }
  return { answers, unused };
}

/** Sin letra y con varias dudas, un número solo no dice a cuál se refiere. */
const matchedByName = (_hit: Hit, segment: string): boolean => /[a-zñ]{3,}/i.test(fold(segment).replace(/\b(dos|tres|cuatro|cinco|seis|ambas|ambos)\b/g, ""));
