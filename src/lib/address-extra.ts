/**
 * Separa de una dirección escrita por el cliente lo que el geocoder no entiende (piso, depto, lote, timbre…)
 * de la calle y altura. Sin dependencias: lo usan la app (cotizar/guardar el pedido) y el Worker del bot (resumen).
 */
const EXTRA_RE = /\b(?:piso\s*[\w°]+|p\.?\s*\d+\w*|(?:dto|dpto|depto|departamento)\.?\s*[\w°]+|\d+\s*°\s*[a-z]?\b|lote\s*\w+|casa\s*\w+|timbre\s*\w+|torre\s*\w+|local\s*\w+|uf\s*\d+)/gi;

/** «8 A», «8» o «PB» en su propio tramo después de una coma: sin esto el geocoder no encuentra la calle. */
const LOOSE_UNIT_RE = /,\s*(\d{1,2}\s*[a-z]?|pb(?:\s*[a-z\d]{1,2})?)\s*(?=,|$)/gi;
/** «Piedras 1841 8 A»: sin coma se exige altura de 3 cifras o más y letra, para no tocar «Calle 8 1234». */
const INLINE_UNIT_RE = /(\d{3,5})\s+(\d{1,2}\s*[a-z])\s*(?=,|$)/gi;

export interface AddressParts {
  /** Calle, altura y barrio/localidad: lo que se manda al geocoder. */
  street: string;
  /** Piso, depto, lote, timbre… tal cual los escribió el cliente ("piso 3 dto B"); vacío si no hay. */
  extra: string;
}

export function splitAddressExtra(text: string): AddressParts {
  const named = text.match(EXTRA_RE) ?? [];
  const bare = text.replace(EXTRA_RE, " ");
  const loose = [...bare.matchAll(LOOSE_UNIT_RE)].map((m) => m[1] ?? "");
  const withoutLoose = bare.replace(LOOSE_UNIT_RE, "");
  const inline = [...withoutLoose.matchAll(INLINE_UNIT_RE)].map((m) => m[2] ?? "");
  const extras = [...named, ...loose, ...inline];
  const street = withoutLoose
    .replace(INLINE_UNIT_RE, "$1")
    .replace(/\s*,\s*(,\s*)+/g, ", ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,]+|[\s,]+$/g, "");
  return { street: street || text.trim(), extra: extras.map((e) => e.trim().replace(/\s+/g, " ")).join(" ") };
}
