/**
 * Control puro de una cotización contra lo que el cliente escribió en ESTE mensaje (sin red ni base).
 * El modelo a veces elige el id de un producto parecido («Agua con gas» por «sin gas», «Porción Fugazzeta» por
 * «una grande de jamón y morrón») o repite una cantidad (12 de carne cuando pidió 6). Si algo no cuadra, `quote_order` no cotiza
 * y le devuelve al modelo qué corregir. Heurístico y conservador: ante la duda (texto ambiguo, docenas, sin menú) no marca nada.
 */

import { normalizeInbound } from "../guardrails.ts";
import { parseSiteOrder, siteProductText, type SiteOrder } from "./site-order.ts";

interface MenuName { id: string; name: string }
interface QuoteLine { product_id: string; qty: number }

const fold = (s: string): string => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Pares de variantes que el cliente distingue con una palabra: si nombra solo una, la línea no puede ser de la otra. */
const VARIANTS: ReadonlyArray<{ a: { label: string; re: RegExp }; b: { label: string; re: RegExp } }> = [
  { a: { label: "con gas", re: /\bcon gas\b/ }, b: { label: "sin gas", re: /\bsin gas\b/ } },
  { a: { label: "grande", re: /\bgrandes?\b/ }, b: { label: "porción", re: /\bporcion(?:es)?\b/ } },
];

const WORD_NUMBERS: Readonly<Record<string, number>> = { un: 1, una: 1, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12 };
/** Palabras que comparten muchos productos: no identifican de cuál habla el cliente. */
const GENERIC = new Set(["empanada", "empanadas", "porcion", "porciones", "grande", "grandes", "pizza", "pizzas", "docena", "docenas", "gaseosa", "bebida"]);
const WINDOW = 4;
/** Palabras de relleno que a veces empiezan igual que un producto del menú. */
const FILLER = new Set(["para", "pedido", "mejor", "quiero", "dame", "delivery", "entre", "tambien", "ademas"]);

const words = (s: string): string[] => fold(s).split(/[^a-z0-9ñ]+/).filter(Boolean);
const numberOf = (w: string): number | null => (/^\d{1,3}$/.test(w) ? Number(w) : (WORD_NUMBERS[w] ?? null));
/** Palabras que identifican al producto (4+ letras, sin las genéricas), por su prefijo de 4 letras. */
const keyPrefixes = (name: string): Set<string> => new Set(words(name).filter((w) => w.length >= 4 && !GENERIC.has(w)).map((w) => w.slice(0, 4)));

/** Productos del menú con la variante pedida (`want`) que además comparten una palabra con el texto del cliente. */
function candidates(menu: readonly MenuName[], want: RegExp, textWords: ReadonlySet<string>): MenuName[] {
  return menu
    .filter((m) => want.test(fold(m.name)))
    .filter((m) => [...keyPrefixes(m.name)].some((p) => textWords.has(p)))
    .slice(0, 5);
}

/**
 * El texto nombra las dos variantes («una muzza grande y 2 porciones de calabresa»): ¿este producto aparece solo junto a `wanted`?
 * Se mira por tramos del pedido. No se puede saber si su nombre está en un tramo sin variante o con `other`, ni si un tramo con `other`
 * no nombra producto («un agua con gas y una sin gas»: puede ser este mismo).
 */
function onlyWithVariant(foldedText: string, name: string, menu: readonly MenuName[], wanted: RegExp, other: RegExp): boolean {
  const keys = keyPrefixes(name);
  const menuKeys = new Set(menu.flatMap((m) => [...keyPrefixes(m.name)]));
  const names = (part: string, among: ReadonlySet<string>): boolean => words(part).some((w) => w.length >= 4 && among.has(w.slice(0, 4)));
  const parts = foldedText.split(/[,;+\n]|\sy\s|\smas\s/);
  if (parts.some((part) => other.test(part) && !names(part, menuKeys))) return false;
  const mentions = parts.filter((part) => names(part, keys));
  return mentions.length > 0 && mentions.every((part) => wanted.test(part) && !other.test(part));
}

function variantError(text: string, lines: readonly QuoteLine[], menu: readonly MenuName[], byId: ReadonlyMap<string, string>): string | null {
  const t = fold(text);
  const textPrefixes = new Set(words(text).filter((w) => w.length >= 4).map((w) => w.slice(0, 4)));
  for (const { a, b } of VARIANTS) {
    const hasA = a.re.test(t);
    const hasB = b.re.test(t);
    if (!hasA && !hasB) continue;
    for (const l of lines) {
      const name = byId.get(l.product_id);
      if (!name) continue;
      const f = fold(name);
      if (a.re.test(f) === b.re.test(f)) continue;
      const [wanted, other] = a.re.test(f) ? [b, a] : [a, b];
      const contradicts = hasA && hasB ? onlyWithVariant(t, name, menu, wanted.re, other.re) : wanted.re.test(t);
      if (!contradicts) continue;
      const options = candidates(menu, wanted.re, textPrefixes).map((m) => `«${m.name}» (product_id ${m.id})`);
      return (
        `El cliente pidió «${wanted.label}» pero elegiste «${name}», que es «${other.label}». Corregí la línea con el producto que corresponde` +
        (options.length > 0 ? `: ${options.join(", ")}.` : `: buscalo por nombre en get_menu o get_categoria (la carta agrupa variantes bajo un solo nombre).`) +
        " No se lo menciones al cliente."
      );
    }
  }
  return null;
}

/** Cantidades que el cliente escribió pegadas a un producto: [número, palabras clave (prefijos) que lo siguen]. */
function numbersWithWords(text: string): Array<{ n: number; next: string[]; pair: string[] }> {
  const tokens = words(text);
  const out: Array<{ n: number; next: string[]; pair: string[] }> = [];
  tokens.forEach((tok, i) => {
    const n = numberOf(tok);
    if (n === null) return;
    const next: string[] = [];
    for (const w of tokens.slice(i + 1, i + 1 + WINDOW)) {
      if (numberOf(w) !== null) break;
      if (w.length >= 4 && !FILLER.has(w)) next.push(w.slice(0, 4));
    }
    // «4 quesos»: el número también puede ser parte del nombre («Cuatro quesos»): se compara el par «número palabra».
    const numWord = Object.entries(WORD_NUMBERS).find(([, v]) => v === n)?.[0];
    const following = tokens[i + 1] ?? "";
    out.push({ n, next, pair: [`${tok} ${following}`, ...(numWord ? [`${numWord} ${following}`] : [])] });
  });
  return out;
}

function quantityError(text: string, lines: readonly QuoteLine[], menu: readonly MenuName[], byId: ReadonlyMap<string, string>): string | null {
  const t = fold(text);
  // Docenas y medias docenas las arma el sistema con otras cuentas: no se controlan.
  if (/\b(docenas?|media|medio)\b/.test(t)) return null;
  const keys = new Map<string, Set<string>>();
  for (const l of lines) if (!keys.has(l.product_id)) keys.set(l.product_id, keyPrefixes(byId.get(l.product_id) ?? ""));
  const folded = menu.map((m) => fold(m.name));
  for (const { n, next, pair } of numbersWithWords(text)) {
    // El número es parte del nombre de un producto («Cuatro quesos»), no una cantidad.
    if (pair.some((p) => !p.endsWith(" ") && folded.some((f) => f.includes(p)))) continue;
    const hit = lines.filter((l) => [...(keys.get(l.product_id) ?? [])].some((p) => next.includes(p)));
    if (hit.length === 0) {
      // El cliente nombra un producto del menú con su cantidad y ninguna línea lo contiene: el modelo eligió otro producto (o lo omitió).
      const named = menu.filter((m) => [...keyPrefixes(m.name)].some((p) => next.includes(p))).slice(0, 4);
      if (named.length > 0) {
        const options = named.map((m) => `«${m.name}» (product_id ${m.id})`).join(", ");
        return `El cliente pidió ${n} de algo que coincide con ${options}, y ninguna línea de la cotización es de ese producto. Corregí la cotización con el producto que pidió (y su cantidad). No se lo menciones al cliente.`;
      }
      continue;
    }
    const sum = hit.reduce((acc, l) => acc + l.qty, 0);
    if (sum === n || hit.some((l) => l.qty === n)) continue;
    const names = [...new Set(hit.map((l) => byId.get(l.product_id) ?? ""))].map((x) => `«${x}»`).join(", ");
    return `El cliente pidió ${n} de lo que coincide con ${names} pero la cotización lleva ${sum}. Corregí las cantidades: no sumes ni repitas unidades (si dudás, repreguntá). No se lo menciones al cliente.`;
  }
  return null;
}

// ---------- producto ambiguo (varias variantes del mismo nombre) ----------

/** Claves para comparar productos: palabras de 4+ letras (prefijo de 4, sin las genéricas), medidas pegadas («1l», «473») y números 3+ dígitos. */
function ambigKeys(text: string): string[] {
  const out: string[] = [];
  for (const w of words(text)) {
    if (/^\d+[a-z]+$/.test(w) || /^\d{3,}$/.test(w)) out.push(w);
    else if (w.length >= 4 && !GENERIC.has(w) && !/^\d+$/.test(w)) out.push(w.slice(0, 4));
    else if (w === "sin" || w === "con" || w === "gas") out.push(w); // «con gas» / «sin gas» distinguen productos
  }
  return out;
}

/** Claves del texto del cliente: además, «4 quesos» suma «cuatro» y «1 L / 1 litro» suma «1l». */
function textKeys(text: string): Set<string> {
  const keys = new Set(ambigKeys(text));
  const t = fold(text);
  for (const m of t.matchAll(/\b(\d{1,2})\s+(?=[a-zñ])/g)) {
    const word = Object.entries(WORD_NUMBERS).find(([, n]) => n === Number(m[1]))?.[0];
    if (word && word.length >= 4) keys.add(word.slice(0, 4));
  }
  if (/\b1\s*(l|lt|lts|litro)\b/.test(t)) keys.add("1l");
  return keys;
}

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && [...a].every((x) => b.has(x));

/**
 * El cliente nombró un producto sin precisar cuál de sus variantes («una Quilmes» con 3 Quilmes en el menú) y el modelo eligió una al azar.
 * Si la línea tiene una palabra que el cliente no dijo y hay otro producto que el texto describe igual de bien, se devuelve al modelo
 * para que pregunte solo por eso (sin descartar el resto del pedido ni mostrar la carta).
 */
function ambiguityError(text: string, lines: readonly QuoteLine[], menu: readonly MenuName[], byId: ReadonlyMap<string, string>): string | null {
  const tk = textKeys(text);
  const seen = new Set<string>();
  const pending: string[] = [];
  for (const l of lines) {
    if (seen.has(l.product_id)) continue;
    seen.add(l.product_id);
    const name = byId.get(l.product_id);
    if (!name) continue;
    const keys = ambigKeys(name);
    const head = keys[0];
    if (!head || !tk.has(head)) continue;
    const matched = new Set(keys.filter((k) => tk.has(k)));
    if (matched.size === keys.length) continue; // el cliente dijo todo lo que dice el nombre
    const rivals = menu.filter((m) => {
      if (m.id === l.product_id) return false;
      const k = ambigKeys(m.name);
      return k[0] === head && sameSet(new Set(k.filter((x) => tk.has(x))), matched);
    });
    if (rivals.length === 0) continue;
    const options = [name, ...rivals.map((r) => r.name)].slice(0, 6).map((n) => `«${n}»`).join(", ");
    pending.push(`«${name.split(/[\s(]/)[0]}…»: ${options}`);
  }
  if (pending.length === 0) return null;
  return (
    `El cliente no precisó qué variante quiere y elegiste una al azar. Opciones: ${pending.join(" | ")}. ` +
    "NO cotices todavía: respondele con UNA pregunta corta solo por eso (ofrecé las opciones más cercanas por su nombre, sin precios) y decile que el resto del pedido ya lo tenés anotado. " +
    "No muestres la carta ni uses la plantilla «Decime qué querés pedir». Cuando elija, cotizá todo el pedido junto (lo anterior más lo que elija)."
  );
}

/** «Media docena» (y ninguna docena entera) no es el producto «Docena de empanadas»: son 6 sueltas del gusto. */
function halfDozenError(text: string, lines: readonly QuoteLine[], byId: ReadonlyMap<string, string>): string | null {
  const t = fold(text);
  if (!/\bmedia docena\b/.test(t)) return null;
  // Hay alguna docena entera («una docena», «2 docenas», «docena y media»): no se controla.
  if (/\bdocenas\b|docena y media|\b(?:una|1|dos|2|tres|3) docena\b/.test(t.replace(/media docena/g, ""))) return null;
  const dozen = lines.find((l) => /\bdocena\b/.test(fold(byId.get(l.product_id) ?? "")));
  if (!dozen) return null;
  return `El cliente pidió «media docena»: son 6 empanadas sueltas de ese gusto, NO el producto «${byId.get(dozen.product_id)}». Cotizá cada gusto como empanada suelta con su cantidad exacta. No se lo menciones al cliente.`;
}

/** Palabras que identifican un producto, para reconocer el mismo producto escrito distinto en el pedido y en la carta. */
const sameProduct = (a: string, b: string): boolean => {
  const [x, y] = [keyPrefixes(a), keyPrefixes(b)];
  return x.size > 0 && y.size > 0 && ([...x].every((k) => y.has(k)) || [...y].every((k) => x.has(k)));
};

/**
 * Un componente de una promo del pedido del sitio ya viene incluido en el precio de la promo: si se cotiza como línea propia
 * sin que el cliente lo haya pedido aparte (o en mayor cantidad que la pedida) se cobra dos veces.
 */
function componentError(site: SiteOrder, lines: readonly QuoteLine[], byId: ReadonlyMap<string, string>): string | null {
  const components = site.lines.flatMap((l) => l.components.map((c) => c.replace(/^\d+\s+/, "")));
  if (components.length === 0) return null;
  const qtyById = new Map<string, number>();
  for (const l of lines) qtyById.set(l.product_id, (qtyById.get(l.product_id) ?? 0) + l.qty);
  for (const [id, qty] of qtyById) {
    const name = byId.get(id);
    if (!name || !components.some((c) => sameProduct(name, c))) continue;
    const own = site.lines.filter((l) => sameProduct(name, l.name)).reduce((n, l) => n + l.qty, 0);
    if (own > 0 && qty <= own) continue;
    return `«${name}» es un componente de una promo del pedido del sitio y ya está en su precio: no se cotiza como línea propia (el cliente no lo pidió aparte${own > 0 ? ` en esa cantidad: pidió ${own}` : ""}). Va en \`options\` de la línea de la promo (option_id de grupos_de_opciones). Corregí la cotización. No se lo menciones al cliente.`;
  }
  return null;
}

/** Mensaje de error para el modelo si la cotización contradice el texto del cliente; null si cuadra o no se puede saber. */
export function checkQuoteAgainstText(rawText: string, lines: readonly QuoteLine[], menu: readonly MenuName[]): string | null {
  // Pedido del sitio: solo cuentan sus líneas de producto; los componentes de una promo, el total y la dirección no son productos pedidos.
  const site = parseSiteOrder(normalizeInbound(rawText));
  const text = site ? siteProductText(site) : rawText;
  if (!text.trim() || menu.length === 0) return null;
  const byId = new Map(menu.map((m) => [m.id, m.name] as const));
  return (site ? componentError(site, lines, byId) : null) ?? halfDozenError(text, lines, byId) ?? variantError(text, lines, menu, byId) ?? quantityError(text, lines, menu, byId) ?? ambiguityError(text, lines, menu, byId);
}
