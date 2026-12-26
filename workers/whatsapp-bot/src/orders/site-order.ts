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
}

const DASH = "[-–—‒―−]";
const BULLET = /^\s*[•●▪‣]\s*(.+)$/;
const SUBLINE = new RegExp(`^\\s*${DASH}\\s*(.+)$`);
const KEY_LINE = /^\s*(total estimado|entrega|direccion|pago|nombre|aclaraciones?)\s*:\s*(.*)$/;
const NOTES_LINE = /^[ \t]*aclaraciones?[ \t]*:.*$/gim;
const HEADER = /(?:^|\n)[ \t]*(?:pedido(?:[ \t]+web)?(?:[ \t]*#[ \t]*(\d+))?[ \t]*\n\s*)?¡?hola\b[^\n]*?\bquisiera pedir\s*:/i;
const PROMO_HEADER = /¡?hola\b[^\n]*?\bquiero pedir la promo\s+\*?([^*\n]+?)\*?\s*(?:\(\s*\$?\s*([\d.,]+)\s*\))?\s*:/i;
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

const empty = (): Omit<SiteOrder, "lines" | "number" | "total" | "outside"> => ({ fulfillment: null, address: null, payment: null, name: null, notes: null });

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

const HEADER_ALL = new RegExp(HEADER.source, "gi");
const PROMO_HEADER_ALL = new RegExp(PROMO_HEADER.source, "gi");

/** Pedido del sitio en el texto (puede venir precedido de otros mensajes del lote), o null si no lo es. Si hay varios, vale el último. */
export function parseSiteOrder(text: string): SiteOrder | null {
  const t = text.replace(/\r\n?/g, "\n").replace(/[  ]/g, " ");
  const heads = [...t.matchAll(HEADER_ALL), ...t.matchAll(PROMO_HEADER_ALL)].sort((x, y) => (x.index ?? 0) - (y.index ?? 0));
  const head = heads.at(-1);
  if (!head) return null;
  const promo = PROMO_HEADER.test(head[0]) && !HEADER.test(head[0]) ? PROMO_HEADER.exec(head[0]) : null;
  const fields = { ...empty(), total: promo?.[2] ? parseMoney(promo[2]) : null };
  const lines: SiteOrderLine[] = [];
  const promoComponents: string[] = [];
  const outside: string[] = [t.slice(0, heads[0].index ?? 0).trim()];
  let current: SiteOrderLine | null = null;

  for (const raw of t.slice((head.index ?? 0) + head[0].length).split("\n")) {
    if (!raw.trim()) continue;
    const key = KEY_LINE.exec(fold(raw));
    if (key) {
      applyKey(fields, key[1], raw.slice(raw.indexOf(":") + 1));
      current = null;
      continue;
    }
    const bullet = BULLET.exec(raw);
    if (bullet) {
      if (promo) {
        const comp = /^(\d+)\s+(.+)$/.exec((PRICE_TAIL.exec(bullet[1].trim())?.[1] ?? bullet[1]).trim());
        if (comp) promoComponents.push(`${comp[1]} ${comp[2]}`);
        else outside.push(raw.trim());
      } else {
        current = parseItem(bullet[1]);
        if (current) lines.push(current);
        else outside.push(raw.trim());
      }
      continue;
    }
    const sub = SUBLINE.exec(raw);
    if (sub && current) current.components.push(...splitComponents(sub[1]));
    else outside.push(raw.trim());
  }

  if (promo) {
    lines.push({ qty: 1, name: promo[1].trim(), option: null, components: promoComponents });
  }
  if (lines.length === 0 || (promo && promoComponents.length === 0)) return null;
  const number = !promo && head[1] ? Number(head[1]) : null;
  return { number, lines, ...fields, outside: outside.filter(Boolean).join("\n") };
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
