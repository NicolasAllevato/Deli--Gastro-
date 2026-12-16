/**
 * Carta en PDF con el diseño de la carta impresa del local: fondo crema, marco fileteado, logo, jugador de fondo
 * y la pelota abajo (imágenes extraídas de la carta original, ver scripts/carta-pdf-assets.py), con fuentes Lora
 * embebidas. PDF 1.4 escrito a mano, sin dependencias: corre igual en Workers (OpenNext), en Node y en los tests.
 * Los precios llegan ya resueltos desde los productos (nunca se guardan en la carta).
 */
import * as assets from "./assets.generated.ts";
import type { CartaFontAsset, CartaImageAsset } from "./assets.generated.ts";
import { precioUnicoGustos } from "./gustos.ts";

export interface CartaPdfItem {
  nombre: string;
  nota?: string | null;
  /** Un precio por columna (null = sin precio vinculado: se muestra solo el nombre). */
  precios: (number | null)[];
  /** Apto celíacos: la web muestra un sello; el PDF no lo dibuja. */
  sinTacc?: boolean;
}

export interface CartaPdfSection {
  titulo: string;
  /** Rótulos de las columnas de precio (p. ej. ["8 porciones", "Porción"]). Vacío = una columna sin rótulo. */
  columnas: string[];
  /** "gustos": un solo precio en el título (el del primer ítem con precio) y los ítems sin precio. */
  estilo: "lista" | "gustos";
  nota?: string | null;
  items: CartaPdfItem[];
}

export interface CartaPdfInput {
  secciones: CartaPdfSection[];
  footer?: string;
  /** Sufijo del precio único de las secciones «gustos» (en español, «c/u»). */
  sufijoUnico?: string;
  /** Lema traducido; sin él queda el español, que viene dentro de la imagen del logo. */
  lema?: string;
}

const W = 595.28;
const H = 841.89;
const X0 = 84;
const COL_RIGHT = 392;
const COL_W = 64;
const TOP = 670;
/** Límite inferior del contenido en la hoja 1: arriba de las esquinas y la pelota del marco. */
const BOTTOM = 236;
/** Hojas 2+: el fileteado rojo va pegado a los bordes; el texto baja hasta arriba de la guarda inferior. */
const BOTTOM_REST = 64;

const RED = "0.70 0.09 0.08";
const INK = "0.16 0.10 0.07";
const MUTED = "0.45 0.33 0.25";
const CREAM = "0.965 0.910 0.820";

/** "$25.000" (con coma si tiene centavos). */
export function pesosCarta(value: number): string {
  const cents = Math.round(value * 100);
  const int = Math.trunc(Math.abs(cents) / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const dec = Math.abs(cents) % 100;
  return `${cents < 0 ? "-" : ""}$${int}${dec ? `,${String(dec).padStart(2, "0")}` : ""}`;
}

// --- texto WinAnsi ------------------------------------------------------------------------------------------
const CP1252: Record<string, number> = { "€": 0x80, "‚": 0x82, "„": 0x84, "…": 0x85, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "•": 0x95, "–": 0x96, "—": 0x97 };

/** Códigos WinAnsi del texto: lo que no entra (emojis, etc.) se descarta. */
export function winAnsi(text: string): number[] {
  const out: number[] = [];
  for (const ch of text.replace(/\s+/g, " ")) {
    const code = ch.codePointAt(0) ?? 0;
    if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) out.push(code);
    else if (CP1252[ch]) out.push(CP1252[ch]);
  }
  return out;
}

const width = (font: CartaFontAsset, text: string, size: number): number =>
  winAnsi(text).reduce((acc, c) => acc + (font.widths[c - 32] ?? 500), 0) * size / 1000;

const pdfString = (text: string): string =>
  `(${winAnsi(text).map((c) => (c === 0x28 || c === 0x29 || c === 0x5c ? `\\${String.fromCharCode(c)}` : c < 0x80 ? String.fromCharCode(c) : `\\${c.toString(8).padStart(3, "0")}`)).join("")})`;

type FontKey = "R" | "B" | "I";
const FONTS: Record<FontKey, CartaFontAsset> = { R: assets.loraRegular, B: assets.loraBold, I: assets.loraItalic };

/** Recorta con "…" hasta que entre en el ancho. */
function fit(text: string, font: FontKey, size: number, max: number): string {
  if (width(FONTS[font], text, size) <= max) return text;
  let t = text;
  while (t.length > 1 && width(FONTS[font], `${t}…`, size) > max) t = t.slice(0, -1);
  return `${t.trimEnd()}…`;
}

/** Parte una palabra más ancha que la línea en trozos que entran. */
function splitWord(word: string, font: FontKey, size: number, max: number): string[] {
  const parts: string[] = [];
  let current = "";
  for (const ch of word) {
    if (current && width(FONTS[font], current + ch, size) > max) {
      parts.push(current);
      current = ch;
    } else current += ch;
  }
  return [...parts, current];
}

/**
 * Parte el texto en líneas que entran en `max`. Un texto que ya entra queda en una sola línea, igual que antes.
 * Solo si pasa de `maxLines` se recorta la última con "…" (para no pisar el resto de la hoja).
 */
export function wrapText(text: string, font: FontKey, size: number, max: number, maxLines = 3): string[] {
  if (width(FONTS[font], text, size) <= max) return [text];
  const clean = text.replace(/\s+/g, " ").trim();
  const lines: string[] = [];
  let current = "";
  for (const word of clean.split(" ").flatMap((w) => (width(FONTS[font], w, size) > max ? splitWord(w, font, size, max) : [w]))) {
    const candidate = current ? `${current} ${word}` : word;
    if (!current || width(FONTS[font], candidate, size) <= max) current = candidate;
    else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = fit(`${kept[maxLines - 1]} ${lines.slice(maxLines).join(" ")}`, font, size, max);
  return kept;
}

// --- páginas ------------------------------------------------------------------------------------------------
type ImageKey = "marco" | "logo" | "jugador" | "marcoSuperior" | "pie";
const IMAGES: Record<ImageKey, CartaImageAsset> = {
  marco: assets.marco,
  logo: assets.logo,
  jugador: assets.jugador,
  marcoSuperior: assets.marcoSuperior,
  pie: assets.pie,
};
/** Tramo de laterales que une el marco superior con el fileteado de abajo en las hojas 2+. */
const RAIL_FROM = 120;
const RAIL_TO = 246;
/** Posición del jugador: arranca pasando la última columna de precios. */
export const JUGADOR = { x: COL_RIGHT + 8, y: 262, w: 182, h: 182 * (assets.jugador.h / assets.jugador.w) };

/** Franja del lema en español dentro de la imagen del logo: se tapa para escribir el traducido. */
const LEMA = { x: 160, y: 686, w: 290, h: 21, baseline: 692, size: 11 };

class Page {
  ops: string[] = [];
  y = TOP;
  readonly first: boolean;
  constructor(first: boolean, lema?: string) {
    this.first = first;
    this.ops.push(`${CREAM} rg 0 0 ${W} ${H} re f`);
    // El jugador va siempre a la derecha de la columna de precios (COL_RIGHT): nunca queda debajo del texto.
    this.ops.push("q /GsJugador gs");
    this.image("jugador", JUGADOR.x, JUGADOR.y, JUGADOR.w, JUGADOR.h);
    this.ops.push("Q");
    if (first) this.image("marco", -1, -40, 597, 895);
    else {
      // Hojas 2+: como la carta original (esquinas arriba, fileteado rojo abajo) y, en el hueco entre los dos,
      // un tramo de los laterales del marco de la hoja 1 para que el marco cubra toda la altura.
      this.image("pie", 11, 1, 585, 247);
      this.image("marcoSuperior", -1, 241, 597, 617);
      this.ops.push(`q 0 ${RAIL_FROM} 70 ${RAIL_TO - RAIL_FROM} re 525 ${RAIL_FROM} 71 ${RAIL_TO - RAIL_FROM} re W n`);
      this.image("marco", -1, -240, 597, 895);
      this.ops.push("Q");
    }
    this.image("logo", 113, 606, 369, 246);
    if (lema) {
      this.ops.push(`${CREAM} rg ${LEMA.x} ${LEMA.y} ${LEMA.w} ${LEMA.h} re f`);
      this.text("I", LEMA.size, INK, (W - width(FONTS.I, lema, LEMA.size)) / 2, LEMA.baseline, lema);
    }
  }
  get bottom(): number {
    return this.first ? BOTTOM : BOTTOM_REST;
  }
  image(key: ImageKey, x: number, y: number, w: number, h: number) {
    this.ops.push(`q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${x.toFixed(2)} ${y.toFixed(2)} cm /${key} Do Q`);
  }
  text(font: FontKey, size: number, color: string, x: number, y: number, value: string) {
    this.ops.push(`BT ${color} rg /F${font} ${size} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td ${pdfString(value)} Tj ET`);
  }
  right(font: FontKey, size: number, color: string, xRight: number, y: number, value: string) {
    this.text(font, size, color, xRight - width(FONTS[font], value, size), y, value);
  }
  /** Puntos guía sutiles entre el nombre y el primer precio. */
  leader(x1: number, x2: number, y: number) {
    if (x2 - x1 < 8) return;
    this.ops.push(`q ${MUTED} RG 0.8 w 1 J [0.1 3.2] 0 d ${x1.toFixed(2)} ${(y + 1.5).toFixed(2)} m ${x2.toFixed(2)} ${(y + 1.5).toFixed(2)} l S Q`);
  }
}

const colRight = (count: number, i: number): number => COL_RIGHT - (count - 1 - i) * COL_W;

const ITEM = 15.5;
/** Interlineados más ajustados, por si alguno evita una hoja casi vacía al final. */
const ITEM_AJUSTADO = [15, 14.5, 14, 13.5];
const NAME_LINE = 13;
const NOTE_LINE = 9;
const TITLE_LINE = 16;
const NOTE_W = COL_RIGHT - X0;

/** Líneas ya partidas de una sección y de cada ítem: el alto y el dibujo salen de los mismos números. */
interface ItemLines {
  name: string[];
  note: string[];
}
interface SectionLines {
  title: string[];
  note: string[];
  items: ItemLines[];
}

/** Ancho que ocupan, contra el borde derecho, las etiquetas de columna o el precio único del título. */
function titleRightEdge(s: CartaPdfSection, cols: number, unico: string | null): number {
  if (s.estilo === "gustos") return unico ? COL_RIGHT - width(FONTS.B, unico, 13) : COL_RIGHT;
  const first = s.columnas[0];
  return first ? colRight(cols, 0) - width(FONTS.I, `(${first})`, 8.5) : COL_RIGHT;
}

function sectionLines(s: CartaPdfSection, unico: string | null): SectionLines {
  const cols = Math.max(1, s.columnas.length);
  const nameMax = (s.estilo === "gustos" ? COL_RIGHT : colRight(cols, 0) - COL_W + 10) - X0 - 6;
  return {
    title: wrapText(s.titulo.toUpperCase(), "B", 15, titleRightEdge(s, cols, unico) - X0 - 10, 2),
    note: s.nota ? wrapText(s.nota, "I", 8.5, NOTE_W, 3) : [],
    items: s.items.map((it) => ({
      name: wrapText(it.nombre, "R", 12, nameMax, 3),
      note: it.nota ? wrapText(`(${it.nota})`, "I", 8.5, NOTE_W - 2, 2) : [],
    })),
  };
}

const sectionHeaderHeight = (l: SectionLines): number => 24 + TITLE_LINE * (l.title.length - 1) + 11 * l.note.length;
const itemHeight = (l: ItemLines, item: number): number => item + NAME_LINE * (l.name.length - 1) + NOTE_LINE * l.note.length;

/** Etiqueta de columna: se achica solo si no entra en su columna, para no pisar a la vecina. */
function columnLabelSize(label: string): number {
  const w = width(FONTS.I, label, 8.5);
  return w <= COL_W - 4 ? 8.5 : Math.max(6.5, (8.5 * (COL_W - 4)) / w);
}

function layout(input: CartaPdfInput): Page[] {
  const normal = layoutCon(input, ITEM);
  for (const item of ITEM_AJUSTADO) {
    const ajustada = layoutCon(input, item);
    if (ajustada.length < normal.length) return ajustada;
  }
  return normal;
}

function layoutCon(input: CartaPdfInput, item: number): Page[] {
  const pages: Page[] = [new Page(true, input.lema)];
  let page = pages[0];
  const ensure = (h: number) => {
    if (page.y - h < page.bottom) {
      page = new Page(false, input.lema);
      pages.push(page);
    }
  };
  const suffix = input.sufijoUnico ?? "c/u";

  for (const s of input.secciones) {
    if (s.items.length === 0) continue;
    const unico = s.estilo === "gustos" ? precioUnicoGustos(s.items) : undefined;
    const unicoText = unico !== undefined ? `${pesosCarta(unico)} ${suffix}` : null;
    const lines = sectionLines(s, unicoText);
    ensure(sectionHeaderHeight(lines) + itemHeight(lines.items[0], item));
    if (page.y !== TOP) page.y -= 8;
    const cols = Math.max(1, s.columnas.length);
    lines.title.forEach((line, i) => page.text("B", 15, RED, X0, page.y - TITLE_LINE * i, line));
    if (unicoText) page.right("B", 13, INK, COL_RIGHT, page.y, unicoText);
    else if (s.estilo !== "gustos") {
      s.columnas.forEach((label, i) => page.right("I", columnLabelSize(`(${label})`), RED, colRight(cols, i), page.y, `(${label})`));
    }
    page.y -= 6 + TITLE_LINE * (lines.title.length - 1);
    page.ops.push(`q ${RED} RG 0.6 w ${X0} ${page.y.toFixed(2)} m ${COL_RIGHT} ${page.y.toFixed(2)} l S Q`);
    page.y -= 14;
    lines.note.forEach((line, i) => page.text("I", 8.5, MUTED, X0, page.y + 3 - 11 * i, line));
    page.y -= 11 * lines.note.length;
    s.items.forEach((it, n) => {
      const l = lines.items[n];
      ensure(itemHeight(l, item));
      l.name.forEach((line, i) => page.text("R", 12, INK, X0, page.y - NAME_LINE * i, line));
      if (s.estilo !== "gustos") {
        const prices = Array.from({ length: cols }, (_, i) => it.precios[i] ?? null);
        const firstWithPrice = prices.findIndex((p) => p !== null);
        if (firstWithPrice >= 0) {
          const firstX = colRight(cols, firstWithPrice) - width(FONTS.B, pesosCarta(prices[firstWithPrice] as number), 12);
          page.leader(X0 + width(FONTS.R, l.name[0], 12) + 4, firstX - 4, page.y);
        }
        prices.forEach((p, i) => {
          if (p !== null) page.right("B", 12, INK, colRight(cols, i), page.y, pesosCarta(p));
        });
      }
      page.y -= NAME_LINE * (l.name.length - 1);
      l.note.forEach((line, i) => page.text("I", 8.5, MUTED, X0 + 2, page.y - 9.5 - NOTE_LINE * i, line));
      page.y -= NOTE_LINE * l.note.length + item;
    });
  }
  if (input.footer) {
    const footer = wrapText(input.footer, "I", 8, NOTE_W, 3);
    ensure(14 + 10 * (footer.length - 1));
    footer.forEach((line, i) => page.text("I", 8, MUTED, X0, page.y - 4 - 10 * i, line));
  }
  return pages;
}

// --- escritura del PDF --------------------------------------------------------------------------------------
function base64Bytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const latin1Bytes = (s: string): Uint8Array => {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
};

class Writer {
  private chunks: Uint8Array[] = [];
  private size = 0;
  private offsets: number[] = [];
  private next = 1;
  reserve(): number {
    return this.next++;
  }
  private push(bytes: Uint8Array) {
    this.chunks.push(bytes);
    this.size += bytes.length;
  }
  raw(s: string) {
    this.push(latin1Bytes(s));
  }
  obj(id: number, body: string) {
    this.offsets[id] = this.size;
    this.raw(`${id} 0 obj\n${body}\nendobj\n`);
  }
  stream(id: number, dict: string, data: Uint8Array) {
    this.offsets[id] = this.size;
    this.raw(`${id} 0 obj\n<< ${dict} /Length ${data.length} >>\nstream\n`);
    this.push(data);
    this.raw("\nendstream\nendobj\n");
  }
  finish(rootId: number): Uint8Array {
    const xref = this.size;
    let tail = `xref\n0 ${this.next}\n0000000000 65535 f \n`;
    for (let id = 1; id < this.next; id++) tail += `${String(this.offsets[id] ?? 0).padStart(10, "0")} 00000 n \n`;
    tail += `trailer\n<< /Size ${this.next} /Root ${rootId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    this.raw(tail);
    const out = new Uint8Array(this.size);
    let at = 0;
    for (const c of this.chunks) {
      out.set(c, at);
      at += c.length;
    }
    return out;
  }
}

const FONT_NAMES: Record<FontKey, string> = { R: "Lora-Regular", B: "Lora-Bold", I: "Lora-Italic" };

function writeFont(w: Writer, key: FontKey): number {
  const f = FONTS[key];
  const fileId = w.reserve();
  const descId = w.reserve();
  const fontId = w.reserve();
  w.stream(fileId, `/Filter /FlateDecode /Length1 ${f.length}`, base64Bytes(f.file));
  w.obj(
    descId,
    `<< /Type /FontDescriptor /FontName /${FONT_NAMES[key]} /Flags ${key === "I" ? 98 : 34} /FontBBox [-500 -300 1300 1100] ` +
      `/ItalicAngle ${key === "I" ? -12 : 0} /Ascent ${f.ascent} /Descent ${f.descent} /CapHeight 700 /StemV ${key === "B" ? 140 : 80} /FontFile2 ${fileId} 0 R >>`,
  );
  w.obj(
    fontId,
    `<< /Type /Font /Subtype /TrueType /BaseFont /${FONT_NAMES[key]} /FirstChar 32 /LastChar 255 ` +
      `/Widths [${f.widths.join(" ")}] /Encoding /WinAnsiEncoding /FontDescriptor ${descId} 0 R >>`,
  );
  return fontId;
}

function writeImage(w: Writer, img: CartaImageAsset): number {
  const maskId = w.reserve();
  const id = w.reserve();
  w.stream(maskId, `/Type /XObject /Subtype /Image /Width ${img.w} /Height ${img.h} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`, base64Bytes(img.alpha));
  w.stream(id, `/Type /XObject /Subtype /Image /Width ${img.w} /Height ${img.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /SMask ${maskId} 0 R`, base64Bytes(img.jpeg));
  return id;
}

/** Bytes del PDF de la carta. */
export function renderCartaPdf(input: CartaPdfInput): Uint8Array {
  const pages = layout(input);
  const w = new Writer();
  w.raw("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
  const catalogId = w.reserve();
  const pagesId = w.reserve();
  const fontIds = (Object.keys(FONTS) as FontKey[]).map((k) => `/F${k} ${writeFont(w, k)} 0 R`).join(" ");
  const imageIds = (Object.keys(IMAGES) as ImageKey[]).map((k) => `/${k} ${writeImage(w, IMAGES[k])} 0 R`).join(" ");
  const resources = `<< /Font << ${fontIds} >> /XObject << ${imageIds} >> /ExtGState << /GsJugador << /Type /ExtGState /ca 0.3 >> >> >>`;
  const pageIds = pages.map((p) => {
    const contentId = w.reserve();
    const pageId = w.reserve();
    w.stream(contentId, "", latin1Bytes(p.ops.join("\n")));
    w.obj(pageId, `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${W} ${H}] /Resources ${resources} /Contents ${contentId} 0 R >>`);
    return pageId;
  });
  w.obj(pagesId, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`);
  w.obj(catalogId, `<< /Type /Catalog /Pages ${pagesId} 0 R >>`);
  return w.finish(catalogId);
}
