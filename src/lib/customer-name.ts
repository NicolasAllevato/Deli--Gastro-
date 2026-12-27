/**
 * Nombre de un cliente listo para mostrar. Los clientes de prueba se cargan como «PRUEBA · Nombre Apellido»:
 * se quita ese prefijo (PRUEBA seguido de · - – — : | y espacios, sin importar mayúsculas) para no saludar por «PRUEBA».
 * Devuelve null si no queda un nombre usable.
 *
 * Hay una copia idéntica en workers/whatsapp-bot/src/bot/customer-name.ts (el Worker no importa código de la app).
 */
export function cleanCustomerName(name: string | null | undefined): string | null {
  let text = (name ?? "").trim();
  for (;;) {
    const next = text.replace(/^prueba\s*[·\-–—:|•]+\s*/i, "");
    if (next === text) break;
    text = next.trim();
  }
  if (/^prueba$/i.test(text)) return null;
  // Nombres sucios («Juan 1122546549», «Ana - +54 9 11…»): se descartan las palabras con números y los signos sueltos.
  text = text
    .split(/\s+/)
    .filter((word) => /\p{L}/u.test(word) && !/\d/.test(word))
    .join(" ")
    .replace(/^[^\p{L}\p{M}]+|[^\p{L}\p{M}.]+$/gu, "")
    .trim();
  return text.length > 0 ? text : null;
}

const MAX_ORDER_NAME_LENGTH = 60;
const MAX_ORDER_NAME_WORDS = 4;

/**
 * Nombre dicho por el cliente al pedir, listo para guardar en su ficha: primer renglón, solo letras, espacios, apóstrofo, punto y guion,
 * hasta 4 palabras y 60 caracteres. null si no queda un nombre usable (nunca lanza: un nombre malo no puede hacer fallar un pedido).
 */
export function cleanOrderName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const firstLine = raw.slice(0, 500).split(/[\r\n\u2028\u2029]/)[0] ?? "";
  // Un punto entre letras es un dominio («evil.com»), no un nombre; el punto solo va al final de una palabra («Ana.»).
  if (/\p{L}\.\p{L}/u.test(firstLine)) return null;
  const base = cleanCustomerName(firstLine);
  if (!base) return null;
  const words = base
    .replace(/[^\p{L}\p{M}'’.\- ]+/gu, " ")
    .split(/\s+/)
    .filter((word) => /\p{L}/u.test(word))
    .slice(0, MAX_ORDER_NAME_WORDS);
  const name = words.join(" ").slice(0, MAX_ORDER_NAME_LENGTH).trim();
  const letters = Array.from(name).filter((ch) => /\p{L}/u.test(ch)).length;
  return letters >= 2 ? name : null;
}

/** Nombre para el parámetro {{1}} de una plantilla: Meta rechaza parámetros vacíos, así que sin nombre usable va «cliente». */
export function templateFirstName(name: string | null | undefined): string {
  return customerFirstName(name) || "cliente";
}

/** Primer nombre ya limpio ("PRUEBA · Nicolas Allevato" → "Nicolas"); "" si no hay uno usable. */
export function customerFirstName(name: string | null | undefined): string {
  const first = (cleanCustomerName(name) ?? "").split(/\s+/)[0] ?? "";
  return capitalize(first.replace(/[^\p{L}\p{M}'-]/gu, ""));
}

/** «NICOLAS» o «nicolas» → «Nicolas»: el nombre se carga como venga y en un saludo grita o queda raro. */
function capitalize(name: string): string {
  if (name !== name.toUpperCase() && name !== name.toLowerCase()) return name;
  return name.toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_, sep: string, ch: string) => sep + ch.toUpperCase());
}
