/** Normaliza texto para buscar: minúsculas, sin tildes y con espacios colapsados. */
export function normalizeSearch(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** `true` si el nombre contiene la consulta (consulta vacía = coincide todo). */
export function matchesSearch(name: string, query: string): boolean {
  const q = normalizeSearch(query);
  return q === "" || normalizeSearch(name).includes(q);
}
