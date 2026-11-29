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
  return text.length > 0 ? text : null;
}

/** Primer nombre ya limpio ("PRUEBA · Nicolas Allevato" → "Nicolas"); "" si no hay uno usable. */
export function customerFirstName(name: string | null | undefined): string {
  const first = (cleanCustomerName(name) ?? "").split(/\s+/)[0] ?? "";
  return first.replace(/[^\p{L}\p{M}'-]/gu, "");
}
