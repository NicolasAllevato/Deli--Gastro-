/** Comparación de nombres entre el sitio, el menú y las opciones de la app: sin tildes, sin plurales, por conjunto de palabras. */

export const fold = (s: string): string => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Nombre de opción para el cliente: sin el sufijo técnico de Fudo «($0)». */
export const cleanName = (name: string): string => name.replace(/\s*\(\$\s*\d+\)/g, "").replace(/\s+/g, " ").trim();

const ARTICLES = new Set(["de", "del", "la", "el", "los", "las", "un", "una", "y", "e"]);
/** El sitio y la carta nombran con «suave» y «picada» lo mismo: una sola palabra para compararlos. */
const SAME_WORD: Readonly<Record<string, string>> = { suave: "picada" };
/** Palabras de presentación que no distinguen una opción de otra («Pepsi (Lata)» es la Pepsi). */
const PACKAGING = new Set(["lata", "botella", "litro", "litros"]);

function canon(word: string): string {
  const w = word.endsWith("ones") ? word.slice(0, -2) : word.length > 4 && word.endsWith("s") ? word.slice(0, -1) : word;
  return SAME_WORD[w] ?? w;
}

/** Palabras que identifican un nombre; `drop` saca las que no sirven para comparar en ese caso. */
export function nameWords(name: string, drop: ReadonlySet<string> = ARTICLES): Set<string> {
  const words = fold(cleanName(name))
    .replace(/[^a-z0-9ñ\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map(canon)
    .filter((w) => !ARTICLES.has(w) && !drop.has(w));
  return new Set(words);
}

export const optionWords = (name: string): Set<string> => nameWords(name, PACKAGING);

export const sameWords = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size > 0 && a.size === b.size && [...a].every((w) => b.has(w));
export const containsWords = (big: ReadonlySet<string>, small: ReadonlySet<string>): boolean => small.size > 0 && [...small].every((w) => big.has(w));

/** «Docena de empanadas»: 12 empanadas, no un gusto. */
export const isDozenName = (name: string): boolean => nameWords(name).has("docena");

/** «3 Napolitana» → { n: 3, name: "Napolitana" }; sin número, 1. */
export function splitCount(text: string): { n: number; name: string } {
  const m = /^(\d{1,3})\s+(.+)$/.exec(text.trim());
  return m ? { n: Number(m[1]), name: m[2].trim() } : { n: 1, name: text.trim() };
}
