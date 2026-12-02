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
const PHONE_RE = /\+?\d[\d\s().-]{6,}\d/g;
const DATE_LIKE = /^\d{4}-\d{2}-\d{2}/;

/** Quita emails y teléfonos (8 o más dígitos) de un texto; deja intactas las fechas y las cifras cortas. */
export function scrubText(text: string): string {
  return text.replace(EMAIL_RE, REDACTED).replace(PHONE_RE, (m) => {
    const digits = m.replace(/\D/g, "").length;
    return digits >= 8 && !DATE_LIKE.test(m.trim()) ? REDACTED : m;
  });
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
