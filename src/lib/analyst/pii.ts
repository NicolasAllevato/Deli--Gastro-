/**
 * Defensa en profundidad contra datos personales: las herramientas ya devuelven solo agregados,
 * pero todo resultado (y la respuesta final) pasa por acá antes de llegar al modelo o al dueño.
 */
const PII_KEYS = new Set([
  "phone", "telefono", "tel", "celular", "client_phone", "email", "mail", "address", "direccion", "domicilio",
  "customer_name", "client_name", "contact_name", "courier_name", "customername", "clientname",
  "authorname", "authorurl", "authorphotourl", "author", "feedback", "comment", "comentario", "motivo", "notas", "notes",
  "dni", "cuit", "text", "delivery_address", "delivery_lat", "delivery_lng", "lat", "lng",
]);

export const REDACTED = "[dato personal]";

const EMAIL_RE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
// Candidato a teléfono: corrida de dígitos con separadores, que no sigue a un "$", a otro dígito ni a un separador decimal.
const PHONE_RE = /(?<![\w$.,])\+?\d[\d\s().-]{6,}\d(?!\d|[.,]\d)/g;
const DATE_LIKE = /^\d{4}-\d{2}-\d{2}/;
// Monto con separador de miles (10.250.000 o 10,250,000): nunca es un teléfono.
const THOUSANDS = /^\d{1,3}(?:[.,]\d{3})+$/;

function looksLikePhone(candidate: string): boolean {
  const m = candidate.trim();
  const digits = m.replace(/\D/g, "").length;
  if (digits < 8 || digits > 15 || DATE_LIKE.test(m) || THOUSANDS.test(m)) return false;
  const spaced = /[\s()-]/.test(m) || m.startsWith("+");
  // Sin separadores (o solo con puntos) hace falta largo de teléfono para no confundirlo con un monto o un id.
  return spaced || digits >= 10;
}

/** Quita emails y teléfonos de un texto; deja intactas las fechas, los montos ($10.250.000) y las cifras cortas. */
export function scrubText(text: string): string {
  return text.replace(EMAIL_RE, REDACTED).replace(PHONE_RE, (m) => (looksLikePhone(m) ? REDACTED : m));
}

/** Copia del valor sin claves personales y con los textos depurados. No muta la entrada. */
export function sanitize(value: unknown, depth = 0): unknown {
  if (depth > 8) return null;
  if (typeof value === "string") return scrubText(value);
  if (Array.isArray(value)) return value.map((v) => sanitize(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (PII_KEYS.has(k.toLowerCase())) continue;
      out[k] = sanitize(v, depth + 1);
    }
    return out;
  }
  return value;
}
