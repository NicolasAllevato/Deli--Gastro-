/**
 * Lectura pura del pedido que arma el sitio web y llega por WhatsApp como texto (sin red ni base).
 * Reconoce tres formatos: el nuevo («Pedido web #N», con sublíneas de promo), el viejo (componentes entre paréntesis)
 * y el de una promo suelta («Quiero pedir la promo *X* ($N):»). Un mensaje común nunca califica: hace falta el
 * encabezado exacto del sitio y al menos una línea con viñeta «•».
 */

export type SiteFulfillment = "delivery" | "pickup";
export type SitePayment = "Efectivo" | "Mercado Pago";

export interface SiteOrderLine {
  qty: number;
  name: string;
  /** Variante entre paréntesis («Entera», «Porción»). */
  option: string | null;
  /** Lo que va debajo de una promo: sus productos u opciones elegidas, no productos aparte. */
  components: string[];
}

export interface SiteOrder {
  number: number | null;
  lines: SiteOrderLine[];
  fulfillment: SiteFulfillment | null;
  address: string | null;
  payment: SitePayment | null;
  name: string | null;
  notes: string | null;
  total: number | null;
  /** Texto que no es parte del pedido: lo previo al encabezado, viñetas que no se pudieron leer y renglones sueltos. */
  outside: string;
  /** Otro pedido del sitio que venía antes en el mismo texto (una ráfaga): este es el último y el que vale. */
  replaces: SiteOrder | null;
}

const DASH = "[-–—‒―−]";
const BULLET = /^\s*[•●▪‣]\s*(.+)$/;
const SUBLINE = new RegExp(`^\\s*${DASH}\\s*(.+)$`);
const KEY_LINE = /^\s*(total estimado|entrega|direccion|pago|nombre|aclaraciones?)\s*:\s*(.*)$/;
const NOTES_LINE = /^[ \t]*aclaraciones?[ \t]*:.*$/gim;
/** Un renglón de producto más largo que esto no lo arma el sitio: acota el trabajo de las expresiones de abajo. */
const MAX_ITEM_LINE = 600;
const MAX_HEADER_LINE = 200;
const NUMBER_LINE = /^pedido(?: web)?(?: ?# ?(\d{1,9}))?$/i;
const PROMO_PRICE = / ?\(\$? ?([\d.,]{1,20})\)$/;
const PRICE_TAIL = new RegExp(`^(.*\\S)\\s+${DASH}+\\s+(\\$\\s*[\\d.,]+|promo|delivery|sal[oó]n|retiro|env[ií]o|take ?away)\\s*$`, "i");

const fold = (s: string): string => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

function parseMoney(raw: string): number | null {
  const digits = raw.replace(/[^\d.,]/g, "");
  if (!/\d/.test(digits)) return null;
  const value = /,\d{1,2}$/.test(digits) ? Number(digits.replace(/\./g, "").replace(",", ".")) : Number(digits.replace(/[.,]/g, ""));
  return Number.isFinite(value) ? value : null;
}

/** «Pizzas: 1 Muzzarella, 1 Napolitana» → ["1 Muzzarella", "1 Napolitana"] (sin la etiqueta de grupo). */
function splitComponents(raw: string): string[] {
  return raw
    .split(/\s*,\s*/)
    .map((piece) => piece.replace(/^[^:\d]*:\s*/, "").trim())
    .filter(Boolean);
}

function parseItem(rest: string): SiteOrderLine | null {
  const m = /^(\d+)\s*[x×]\s+(.+)$/i.exec(rest.trim());
  if (!m) return null;
  const qty = Number(m[1]);
  let name = m[2].trim();
  name = PRICE_TAIL.exec(name)?.[1] ?? name;
  const paren = /^(.*?)\s*\(([^()]*)\)\s*$/.exec(name);
  if (!paren || !paren[1].trim()) return qty > 0 ? { qty, name, option: null, components: [] } : null;
  const inner = paren[2].trim();
  const grouped = /[:,]|^\d/.test(inner);
  return qty > 0 ? { qty, name: paren[1].trim(), option: grouped ? null : inner || null, components: grouped ? splitComponents(inner) : [] } : null;
}

const empty = (): Omit<SiteOrder, "lines" | "number" | "total" | "outside" | "replaces"> => ({ fulfillment: null, address: null, payment: null, name: null, notes: null });

function applyKey(order: ReturnType<typeof empty> & { total: number | null }, key: string, value: string): void {
  const v = value.trim();
  if (!v) return;
  if (key === "total estimado") order.total = parseMoney(v);
  else if (key === "entrega") order.fulfillment = /retir|take|local/.test(fold(v)) ? "pickup" : /delivery|env|domicilio/.test(fold(v)) ? "delivery" : null;
  else if (key === "direccion") order.address = v;
  else if (key === "pago") order.payment = /efectivo/.test(fold(v)) ? "Efectivo" : /mercado/.test(fold(v)) ? "Mercado Pago" : null;
  else if (key === "nombre") order.name = v;
  else order.notes = v;
}

type Header = { kind: "order" } | { kind: "promo"; name: string; price: number | null };

/**
 * Encabezado del sitio en un renglón ya recortado y con espacios simples. Se busca con `indexOf` y no con una sola expresión:
 * con «.*» y espacios opcionales encadenados, un texto armado a propósito dejaba al bot trabado por minutos.
 */
function headerOf(line: string): Header | null {
  if (line.length > MAX_HEADER_LINE) return null;
  const f = fold(line);
  if (!/^¡?hola\b/.test(f)) return null;
  const order = f.indexOf("quisiera pedir");
  if (order > 0 && f.slice(order + "quisiera pedir".length).trimStart().startsWith(":")) return { kind: "order" };
  const PROMO = "quiero pedir la promo ";
  const promo = f.indexOf(PROMO);
  const colon = line.lastIndexOf(":");
  if (promo < 0 || colon < promo) return null;
  const raw = line.slice(promo + PROMO.length, colon).trim();
  const price = PROMO_PRICE.exec(raw);
  const name = (price ? raw.slice(0, price.index) : raw).replaceAll("*", "").trim();
  return name ? { kind: "promo", name, price: price ? parseMoney(price[1]) : null } : null;
}

/** Pedido del sitio en el texto (puede venir precedido de otros mensajes del lote), o null si no lo es. Si hay varios, vale el último. */
export function parseSiteOrder(text: string): SiteOrder | null {
  const rows = text.normalize("NFC").replace(/\r\n?/g, "\n").split("\n").map((r) => r.replace(/[ \t\u00a0\u202f]+/g, " ").trim()).filter(Boolean);
  const found = rows.flatMap((row, at) => {
    const header = headerOf(row);
    return header ? [{ header, at }] : [];
  });
  const head = found.at(-1);
  if (!head) return null;
  const numberAt = (at: number): RegExpExecArray | null => (at > 0 ? NUMBER_LINE.exec(rows[at - 1]) : null);
  const promo = head.header.kind === "promo" ? head.header : null;
  const fields = { ...empty(), total: promo?.price ?? null };
  const lines: SiteOrderLine[] = [];
  const promoComponents: string[] = [];
  const outside: string[] = rows.slice(0, found[0].at - (numberAt(found[0].at) ? 1 : 0));
  let current: SiteOrderLine | null = null;

  for (const raw of rows.slice(head.at + 1)) {
    const key = KEY_LINE.exec(fold(raw));
    if (key) {
      applyKey(fields, key[1], raw.slice(raw.indexOf(":") + 1));
      current = null;
      continue;
    }
    if (raw.length > MAX_ITEM_LINE) {
      outside.push(raw);
      current = null;
      continue;
    }
    const bullet = BULLET.exec(raw);
    if (bullet) {
      if (promo) {
        const comp = /^(\d+)\s+(.+)$/.exec((PRICE_TAIL.exec(bullet[1].trim())?.[1] ?? bullet[1]).trim());
        if (comp) promoComponents.push(`${comp[1]} ${comp[2]}`);
        else outside.push(raw);
      } else {
        current = parseItem(bullet[1]);
        if (current) lines.push(current);
        else outside.push(raw);
      }
      continue;
    }
    const sub = SUBLINE.exec(raw);
    if (sub && current) current.components.push(...splitComponents(sub[1]));
    else outside.push(raw);
  }

  if (promo) lines.push({ qty: 1, name: promo.name, option: null, components: promoComponents });
  if (lines.length === 0 || (promo && promoComponents.length === 0)) return null;
  const number = promo ? null : numberAt(head.at)?.[1];
  const before = head.at > 0 && found.length > 1 ? parseSiteOrder(rows.slice(0, head.at).join("\n")) : null;
  return { number: number ? Number(number) : null, lines, ...fields, outside: outside.join("\n"), replaces: before };
}

/** El texto sin su línea de aclaraciones (el campo libre del pedido, el más expuesto a instrucciones disfrazadas). */
export function dropSiteNotes(text: string): string {
  return text.replace(NOTES_LINE, "").replace(/\n{3,}/g, "\n\n");
}

const optionWord = (option: string): string => (/^entera$/i.test(option) ? "grande" : /^porci[oó]n$/i.test(option) ? "porción" : option);

/** Solo las líneas de producto («2 Promo X», «1 Muzzarella grande»): sin componentes, total, nombre ni dirección. */
export function siteProductText(order: SiteOrder): string {
  return order.lines.map((l) => `${l.qty} ${l.name}${l.option ? ` ${optionWord(l.option)}` : ""}`).join("\n");
}

export type OrderOrigin = "sitio" | "whatsapp";

/** De dónde viene el pedido: solo un mensaje con el formato exacto del sitio es del sitio; lo demás se atiende como un pedido hablado. */
export function orderOrigin(text: string): OrderOrigin {
  return parseSiteOrder(text) ? "sitio" : "whatsapp";
}
