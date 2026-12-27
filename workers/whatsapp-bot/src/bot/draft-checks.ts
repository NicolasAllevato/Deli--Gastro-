/**
 * Controles puros sobre el borrador del modelo (sin base de datos ni red): cuando el texto libre afirma un horario o una zona
 * de envío que no coincide con los datos del local, el turno lo descarta (turn.ts → draftIssue) y no le llega al cliente.
 * Son heurísticas conservadoras: ante la duda (sin datos con qué comparar, frases negativas, direcciones) no marcan nada.
 */

import type { CartaSeccion } from "../repo/types.ts";

/** Minúsculas y sin tildes. */
const fold = (text: string): string => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Frases de un texto (corta en . ! ? y saltos de línea; "23.30" no se corta porque no lleva espacio después). */
const sentences = (text: string): string[] => text.split(/(?<=[.!?])\s+|\n/);

// ---------- horarios ----------

/** Frases sobre cuándo abre o cierra el local (ya sin tildes). */
const HOURS_TOPIC = /\b(abr\w*|cierr\w*|cerr\w*|horarios?|atend\w*|atiend\w*|atencion)\b/;

/** Horarios especiales (feriados, fechas) que la configuración no puede expresar: esa frase no se controla. */
const HOURS_EXCEPTION = /\b(feriados?|navidad|fin de ano|ano nuevo|excepcion\w*)\b/;

const MINUTES_PER_DAY = 24 * 60;

/** "11:00" → 660; null si no tiene ese formato. 24:00 equivale a 00:00. */
export function minutesOfDay(hhmm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  const hours = Number(m[1]);
  const minutes = Number(m[2]);
  if (hours > 24 || minutes > 59) return null;
  return (hours * 60 + minutes) % MINUTES_PER_DAY;
}

/** Hora 0-24 que no es parte de un número más largo (ni de los minutos de otra hora). */
const HOUR = "(?<![\\d:.])(2[0-4]|[01]?\\d)";
const asMinutes = (h: string, m?: string): number => ((Number(h) % 24) * 60 + (m ? Number(m) : 0)) % MINUTES_PER_DAY;

/** Horarios que nombra una frase (ya sin tildes): 11:00, 23.30, 11 hs, a las 20, hasta las 23, de 11 a 23. */
export function timesMentioned(sentence: string): number[] {
  const out: number[] = [];
  for (const m of sentence.matchAll(new RegExp(`${HOUR}[:.]([0-5]\\d)\\b`, "g"))) out.push(asMinutes(m[1]!, m[2]));
  for (const m of sentence.matchAll(new RegExp(`${HOUR}\\s*(?:hs?|horas?)\\b`, "g"))) out.push(asMinutes(m[1]!));
  for (const m of sentence.matchAll(new RegExp(`\\b(?:a|hasta|desde)\\s+las?\\s+${HOUR}\\b(?![:.]\\d)`, "g"))) out.push(asMinutes(m[1]!));
  for (const m of sentence.matchAll(new RegExp(`\\bde\\s+${HOUR}(?:[:.]([0-5]\\d))?\\s*(?:hs?)?\\s+a\\s+${HOUR}(?:[:.]([0-5]\\d))?`, "g"))) {
    out.push(asMinutes(m[1]!, m[2]), asMinutes(m[3]!, m[4]));
  }
  return out;
}

/**
 * true si el borrador nombra un horario de apertura o cierre que no es el de la configuración (`open`/`close` en "HH:MM").
 * Solo se miran las frases que hablan de abrir, cerrar, horario o atención; "tu pedido llega a las 21" no cuenta.
 * Sin un horario válido en la configuración no se puede comparar y no marca nada.
 */
export function hoursMismatch(draft: string, hours: { open: string; close: string }): boolean {
  const open = minutesOfDay(hours.open);
  const close = minutesOfDay(hours.close);
  if (open === null || close === null) return false;
  const valid = new Set([open, close]);
  for (const sentence of sentences(fold(draft))) {
    if (!HOURS_TOPIC.test(sentence) || HOURS_EXCEPTION.test(sentence)) continue;
    if (timesMentioned(sentence).some((t) => !valid.has(t))) return true;
  }
  return false;
}

// ---------- zonas de envío ----------

/** Verbo con la primera letra en mayúscula o minúscula (la regex no usa el flag i: el lugar tiene que ser un nombre propio). */
const verb = (word: string): string => `[${word[0]!.toUpperCase()}${word[0]}]${word.slice(1)}`;

/** Frases que prometen el envío y el lugar que sigue («enviamos a Palermo»); captura el nombre propio. */
const DELIVERY_PLACE = new RegExp(
  `(?:${["enviamos", "entregamos", "repartimos", "mandamos", "llegamos", "delivery"].map(verb).join("|")}|${verb("hacemos")}\\s+(?:el\\s+)?${verb("env")}[ií]os?|${verb("env")}[ií]o)` +
    `\\s+(?:sin\\s+problema\\s+)?(?:a|hasta|en)\\s+(?:la\\s+zona\\s+de\\s+|el\\s+barrio\\s+de\\s+|el\\s+barrio\\s+|la\\s+zona\\s+|zona\\s+)?` +
    `(\\p{Lu}[\\p{L}]+(?:\\s+(?:de\\s+|del\\s+|la\\s+|el\\s+)?\\p{Lu}[\\p{L}]+){0,2})`,
  "gu",
);

const NEGATION_BEFORE = /\b(?:no|tampoco|ni|sin)\s+(?:\w+\s+){0,2}$/;
const STREET_WORDS = new Set(["av", "avda", "avenida", "calle", "pasaje", "pje", "bv", "boulevard", "ruta", "diagonal", "diag", "camino"]);
/** Nombres de zona que no son un lugar («Zona 1», «Radio 3 km», «Zona cercana»): con ellos no hay con qué comparar un barrio. */
const GENERIC_ZONE = /^(zona|radio|area|sector|anillo|tarifa)\b|\d|\bkm\b|\b(cercan\w*|extendid\w*|lejan\w*|cerca|lejos)\b/;
const COVERAGE_SENTENCE = /\b(envio\w*|delivery|reparto|repartimos|entreg\w*|llegamos|cobertura|radio|zona)\b/;
const NEGATIVE_SENTENCE = /\b(no|tampoco|fuera|lamentablemente|desafortunadamente|sin cobertura|nunca)\b/;

const normalizeName = (name: string): string => fold(name).replace(/[^a-z0-9ñ ]+/g, " ").replace(/\s+/g, " ").trim();

/** Radio real de envío: si las zonas cargadas («Radio 10 km») llegan más lejos que el radio de la configuración, mandan las zonas (como al cotizar). */
export function coverageKm(zones: readonly { name: string }[], radiusKm: number | null): number | null {
  if (radiusKm === null) return null;
  const fromZones = zones.flatMap((z) => [...z.name.matchAll(/(\d+(?:[.,]\d+)?)\s*km\b/gi)].map((m) => Number(m[1]!.replace(",", "."))));
  return Math.max(radiusKm, ...fromZones);
}

/**
 * true si el borrador promete el envío a un lugar o a una distancia que no figura en los datos del local:
 *  - un barrio con nombre propio que no es ninguna zona cargada (solo si las zonas tienen nombre de lugar: con «Zona 1» o
 *    «Radio 3 km» no hay con qué comparar un barrio);
 *  - «hasta N km» con N mayor al radio de envío (`coverageKm`).
 * Sin zonas ni radio no marca nada. Las frases negativas («no llegamos a Quilmes») y las direcciones (Av. Rivadavia 5000) se ignoran.
 */
export function zoneMismatch(draft: string, data: { zones: readonly { name: string }[]; radiusKm: number | null }): boolean {
  const names = data.zones.map((z) => normalizeName(z.name)).filter(Boolean);
  if (names.some((n) => !GENERIC_ZONE.test(n)) && promisesUnknownPlace(draft, names)) return true;
  const radiusKm = coverageKm(data.zones, data.radiusKm);
  return radiusKm !== null && radiusKm > 0 && promisesFartherThan(draft, radiusKm);
}

function promisesUnknownPlace(draft: string, zoneNames: readonly string[]): boolean {
  for (const m of draft.matchAll(DELIVERY_PLACE)) {
    const place = m[1]!;
    const index = m.index ?? 0;
    if (NEGATION_BEFORE.test(fold(draft.slice(Math.max(0, index - 24), index)))) continue;
    // Una dirección («Rivadavia 5000», «Av. Corrientes») no es una zona: no se compara.
    if (/^\s*\d/.test(draft.slice(index + m[0].length, index + m[0].length + 8))) continue;
    const key = normalizeName(place);
    if (!key || /\d/.test(key) || STREET_WORDS.has(key.split(" ")[0]!)) continue;
    if (!zoneNames.some((z) => z.includes(key) || key.includes(z))) return true;
  }
  return false;
}

function promisesFartherThan(draft: string, radiusKm: number): boolean {
  for (const sentence of sentences(fold(draft))) {
    if (!COVERAGE_SENTENCE.test(sentence) || NEGATIVE_SENTENCE.test(sentence)) continue;
    for (const m of sentence.matchAll(/\b(\d+(?:[.,]\d+)?)\s*km\b/g)) {
      if (Number(m[1]!.replace(",", ".")) > radiusKm) return true;
    }
  }
  return false;
}

// ---------- productos que existen ----------

/** «No tenemos / no hay / no trabajamos …» y lo que sigue hasta una coma, punto o «pero». */
const NEGATED_OFFER = /\bno\s+(?:tenemos|tengo|hay|trabajamos|hacemos|vendemos|manejamos|contamos con|preparamos|elaboramos)\s+([^,.;:!?\n()]+)/g;
const OFFER_TAIL = /\s(?:pero|aunque|sino|por ahora|por el momento|hoy|ahora)\b.*$/;
/** Palabras que no identifican un producto (artículos, relleno y términos genéricos del menú). */
const NOT_A_PRODUCT_WORD = new Set([
  "de", "del", "la", "el", "los", "las", "un", "una", "unos", "unas", "algo", "mas", "nada", "para", "por", "con", "sin", "ese", "esa", "eso",
  "ningun", "ninguna", "disponible", "disponibles", "stock", "opcion", "opciones", "producto", "productos", "promo", "promos", "combo", "combos", "menu",
]);

const wordsOf = (text: string): string[] => fold(text).split(/[^a-z0-9ñ]+/).filter(Boolean);
const stemOf = (word: string): string => (word.length > 3 ? word.replace(/(?:es|s)$/, "") : word);
/** La palabra del menú es la misma del cliente, en singular o plural. */
const sameWord = (menuWord: string, stem: string): boolean => menuWord === stem || menuWord === `${stem}s` || menuWord === `${stem}es`;

/**
 * Variantes de la carta con título + línea + columna («Pizzas Muzzarella Porción»): el producto de la base puede llamarse «Porcion Muzzarella»
 * y no decir «pizza». Una línea suelta de una sección sin columnas (la fainá) también se vende por porción. Las columnas con rótulo numérico («8 porciones») son la pizza entera partida, no una porción suelta: no cuentan.
 */
function cartaVariants(carta: readonly CartaSeccion[]): { name: string; words: string[] }[] {
  return carta.flatMap((s) =>
    s.columnas.length === 0 && s.estilo === "lista"
      ? s.items.flatMap((i) => (i.productos[0] ? [{ name: i.nombre, words: wordsOf(`${s.titulo} ${i.nombre} porcion`) }] : []))
      : s.columnas.length < 2 ? [] : s.items.flatMap((i) =>
      s.columnas.flatMap((col, c) => {
        if (!i.productos[c] || /^\s*\d/.test(col)) return [];
        const name = `${s.titulo} ${i.nombre} ${col}`;
        return [{ name, words: wordsOf(name) }];
      })),
  );
}

/**
 * Si el borrador afirma «no tenemos X» y X es un producto ACTIVO del menú (todas las palabras de X están en su nombre,
 * en singular o plural), devuelve el nombre del producto; si no, null. «No tenemos empanadas de humita» contradice
 * «Empanada Humita». Las frases genéricas («no hay promos») y lo que no está en el menú («no tenemos pastas») no marcan nada.
 */
export function deniesExistingProduct(draft: string, menu: readonly { name: string }[], carta: readonly CartaSeccion[] = []): string | null {
  const products = [...menu.map((p) => ({ name: p.name, words: wordsOf(p.name) })), ...cartaVariants(carta)];
  for (const m of fold(draft).matchAll(NEGATED_OFFER)) {
    const stems = wordsOf((m[1] ?? "").replace(OFFER_TAIL, "")).filter((w) => w.length >= 3 && !NOT_A_PRODUCT_WORD.has(w)).map(stemOf);
    if (stems.length === 0) continue;
    const hit = products.find((p) => stems.every((s) => p.words.some((w) => sameWord(w, s))));
    if (hit) return hit.name;
  }
  return null;
}

const PICKUP_ONLY_CLAIM = /\bsolo\b.{0,40}\bretir|\bretir\w*\b.{0,20}\bsolamente\b|\bno (?:va|van|tiene|tienen|hacemos|se envian?|se pueden? enviar)\b.{0,20}\b(?:envio|delivery|domicilio)/;
/** Fuera de zona sí se ofrece solo retiro: no es una regla del producto. */
const OUT_OF_ZONE = /\b(?:zona|km|lejos|distancia|llegamos)\b/;
const PORTION_OF = /\bporcion(?:es)? de (?:la |el )?([a-z]+)/g;
const GENERIC_NAME_WORD = new Set(["porcion", "grande", "docena", "promo", "combo", "media", "cancha"]);
const nameKeys = (name: string): string[] => wordsOf(name).filter((w) => w.length >= 4 && !/\d/.test(w) && !GENERIC_NAME_WORD.has(w)).map((w) => w.slice(0, 4));

/** Lista de precios correcta con la aclaración falsa: se conserva la lista y se corrige solo esa frase. Sin precios, null. */
export function repairPickupClaim(draft: string): string | null {
  const kept = draft.split("\n").map((line) => sentences(line).filter((s) => !PICKUP_ONLY_CLAIM.test(fold(s))).join(" ")).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return /\$\s?\d/.test(kept) ? `${kept}\n\nSí va con envío 🛵` : null;
}

/**
 * El borrador dice «solo para retirar» de un producto que sí va con envío (el modelo copia la aclaración de las porciones de pizza que
 * quedó en la charla): devuelve la palabra del producto; null si habla de uno marcado `solo_retiro` o no se puede saber.
 */
export function falsePickupOnly(draft: string, turnText: string, menu: readonly { name: string; solo_retiro?: boolean }[]): string | null {
  const marked = new Set(menu.filter((p) => p.solo_retiro).flatMap((p) => nameKeys(p.name)));
  if (marked.size === 0) return null;
  // Lo que va entre paréntesis describe al producto («Fainá Gambeta (Provolone y verdeo)»), no es otro producto.
  const text = fold(draft).replace(/\([^)]*\)/g, " ");
  const claim = text.split(/[.,;\n!?]+/).find((s) => PICKUP_ONLY_CLAIM.test(s));
  if (!claim || OUT_OF_ZONE.test(text)) return null;
  const sendable = new Set(menu.filter((p) => !p.solo_retiro).map((p) => nameKeys(p.name)[0]).filter((k): k is string => Boolean(k) && !marked.has(k!)));
  const mentions = (s: string): { marked: boolean; sendable: string | null } => {
    const said = wordsOf(s).filter((w) => w.length >= 4);
    return { marked: said.some((w) => marked.has(w.slice(0, 4)) || /^pizzas?$/.test(w)), sendable: said.find((w) => sendable.has(w.slice(0, 4))) ?? null };
  };
  const inClaim = mentions(claim);
  if (inClaim.marked || inClaim.sendable) return inClaim.marked ? null : inClaim.sendable;
  const whole = `${text}\n${fold(turnText)}`;
  const scope = mentions(/\bporcion/.test(claim) ? [...whole.matchAll(PORTION_OF)].map((m) => m[1]).join(" ") : whole);
  return scope.marked ? null : scope.sendable;
}

const PERSON = "(?:el |la |un |una |al )?(?:local|persona|humano|alguien|equipo|asesor|encargad[oa]|personal)";

/** Ofrecer o condicionar una derivación («¿querés que…?», «si querés…», «cuando…») no es decir que se hizo; «Sí, te paso…» sí lo es. */
const HYPOTHETICAL = /\?\s*$|^\W*(?:si\b(?!\s*,)|cuando\b)|\bsi (?:queres|quieres|preferis)\b\W*$/;
/** «Para eventos te contacta el local»: cuenta cómo funciona, no promete nada de ahora. */
const HOW_IT_WORKS = /^\W*para (?!solucionar|resolver|revisar|ayudar)[^,]*\b(?:contacta|contactan|escribe|escriben|responde|responden)\b/;

const HANDOFF_CLAIMS: readonly RegExp[] = [
  new RegExp(`\\b(?:te|lo|la) (?:derivo|derivamos|paso|pasamos|transfiero|transferimos) (?:con|a|al) ${PERSON}\\b`),
  new RegExp(`\\b(?:derive|derivamos|derivo|pase|pasamos) (?:tu |el |la )?(?:pedido |consulta |caso |charla )?(?:con|a|al|a la) ${PERSON}`),
  /\bproblema (?:del sistema|tecnico|de sistema)\b|\b(?:falla|error) (?:del sistema|tecnic[oa])\b/,
  /\b(?:un|una) (?:asesor|asesora|encargad[oa]|persona|humano|integrante)\b[^.\n]{0,25}\bte (?:va a |van a )?(?:contactar|contacta|escribir|escribe|responder|responde)/,
  /\b(?:te|se) (?:contacta|contactan|escribe|escriben|responde|responden) (?:el local|una persona|alguien)\b/,
];

/** El borrador dice que deriva al local o que hubo un problema del sistema: solo vale si de verdad se derivó. */
export function claimsHandoff(draft: string): boolean {
  return sentences(fold(draft))
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter((s) => !HYPOTHETICAL.test(s) && !HOW_IT_WORKS.test(s))
    .some((s) => HANDOFF_CLAIMS.some((re) => re.test(s)));
}
