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
