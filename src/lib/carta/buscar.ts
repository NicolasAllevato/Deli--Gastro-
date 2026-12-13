import type { FilaTraduccion } from "./vista-admin.ts";

/** Clave de búsqueda: sin tildes, en minúsculas y con los espacios colapsados. */
export function normalizarBusqueda(texto: string): string {
  return texto.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/** La fila coincide si la consulta aparece en el texto en español, en inglés o en portugués. Consulta vacía = todas. */
export function filaCoincide(fila: Pick<FilaTraduccion, "texto" | "en" | "pt">, consulta: string): boolean {
  const q = normalizarBusqueda(consulta);
  if (!q) return true;
  return [fila.texto, fila.en, fila.pt].some((t) => normalizarBusqueda(t).includes(q));
}
