/** Emparejado de fotos subidas en lote con los platos de la carta: lógica pura, sin DOM. */

export interface MatchProduct {
  id: string;
  name: string;
  categoryName: string | null;
}

/** `ia`: la eligió el agente de fotos (siempre se revisa a mano). */
export type MatchKind = "exacta" | "id" | "sugerida" | "repetido" | "ninguno" | "ia";

export interface MatchResult {
  kind: MatchKind;
  productId: string | null;
  /** Platos posibles cuando no se pudo elegir uno solo (kind "repetido"). */
  candidates: string[];
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

// Palabras que las cámaras y el chat agregan al nombre del archivo y no describen el plato.
const FILE_NOISE = new Set(["img", "imagen", "image", "foto", "photo", "dsc", "pxl", "whatsapp", "copia", "copy", "final", "nueva", "nuevo"]);
const NAME_STOPWORDS = new Set(["de", "del", "la", "el", "los", "las", "con", "y", "a", "al", "en"]);

export function normalizeName(value: string): string {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export function stripExtension(fileName: string): string {
  return fileName.replace(/\.[^./\\]+$/, "");
}

const tokens = (normalized: string) => normalized.split(" ").filter(Boolean);

function fileTokens(base: string): Set<string> {
  return new Set(tokens(normalizeName(base)).filter((t) => !FILE_NOISE.has(t) && !/^\d+$/.test(t)));
}

function productTokens(name: string): string[] {
  return tokens(normalizeName(name)).filter((t) => !NAME_STOPWORDS.has(t));
}

const none: MatchResult = { kind: "ninguno", productId: null, candidates: [] };
const repeated = (ids: string[]): MatchResult => ({ kind: "repetido", productId: null, candidates: ids });

function matchById(base: string, products: readonly MatchProduct[]): MatchResult | null {
  const found = UUID.exec(base)?.[0].toLowerCase();
  const product = found ? products.find((p) => p.id.toLowerCase() === found) : undefined;
  return product ? { kind: "id", productId: product.id, candidates: [] } : null;
}

function matchExact(base: string, products: readonly MatchProduct[]): MatchResult | null {
  const key = normalizeName(base);
  if (!key) return null;
  const same = products.filter((p) => normalizeName(p.name) === key);
  if (same.length === 1) return { kind: "exacta", productId: same[0].id, candidates: [] };
  return same.length > 1 ? repeated(same.map((p) => p.id)) : null;
}

/**
 * Sugerencia conservadora: el archivo tiene que nombrar el plato completo (todas sus palabras);
 * las palabras de más ("grande", "1", "IMG") se toleran. Gana el plato más específico, y si hay empate no se elige ninguno.
 */
function matchTolerant(base: string, products: readonly MatchProduct[]): MatchResult | null {
  const wanted = fileTokens(base);
  const hits = products
    .map((p) => ({ id: p.id, own: productTokens(p.name) }))
    .filter((p) => p.own.length > 0 && p.own.every((t) => wanted.has(t)));
  if (hits.length === 0) return null;
  const best = Math.max(...hits.map((h) => h.own.length));
  const top = hits.filter((h) => h.own.length === best);
  if (top.length === 1) return { kind: "sugerida", productId: top[0].id, candidates: [] };
  return repeated(top.map((h) => h.id));
}

/** Busca el plato de una foto a partir del nombre del archivo: ID, nombre exacto y, por último, sugerencia tolerante. */
export function matchPhoto(fileName: string, products: readonly MatchProduct[]): MatchResult {
  const base = stripExtension(fileName);
  return matchById(base, products) ?? matchExact(base, products) ?? matchTolerant(base, products) ?? none;
}

export type RowStatus = "ok" | "sugerida" | "sugerida-ia" | "sin-plato" | "repetido" | "duplicada";

export interface ReviewEntry {
  productId: string | null;
  match: MatchKind;
  /** La persona eligió el plato a mano: deja de ser una sugerencia. */
  manual: boolean;
}

/** Platos con más de una foto asignada. */
export function duplicatedProducts(entries: readonly Pick<ReviewEntry, "productId">[]): Set<string> {
  const seen = new Set<string>();
  const dups = new Set<string>();
  for (const { productId } of entries) {
    if (!productId) continue;
    if (seen.has(productId)) dups.add(productId);
    seen.add(productId);
  }
  return dups;
}

export function rowStatus(entry: ReviewEntry, dups: ReadonlySet<string>): RowStatus {
  if (!entry.productId) return entry.match === "repetido" && !entry.manual ? "repetido" : "sin-plato";
  if (dups.has(entry.productId)) return "duplicada";
  if (entry.manual) return "ok";
  return entry.match === "sugerida" ? "sugerida" : entry.match === "ia" ? "sugerida-ia" : "ok";
}

/** Una foto se puede subir si tiene plato y no choca con otra del mismo plato. */
export const isUploadable = (status: RowStatus): boolean => status === "ok" || status === "sugerida" || status === "sugerida-ia";
