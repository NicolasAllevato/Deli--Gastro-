export const MIN_DIGITS = 8;
const COMPARE_DIGITS = 10;

/** Solo dígitos: "+54 9 11 5555-0101" → "5491155550101". */
export function normalizePhone(phone: string): string {
  return phone.replace(/\D/g, "");
}

/**
 * Dos teléfonos son el mismo si coinciden en los últimos 10 dígitos. Evita
 * depender del prefijo de país (+54, 549, 0, 15) que cambia entre fuentes.
 */
export function samePhone(a: string, b: string): boolean {
  const left = normalizePhone(a);
  const right = normalizePhone(b);
  if (left.length < MIN_DIGITS || right.length < MIN_DIGITS) return false;
  return left.slice(-COMPARE_DIGITS) === right.slice(-COMPARE_DIGITS);
}

/**
 * Número para WhatsApp en Argentina: solo dígitos, con 549 adelante.
 * "11 5619-4690" → "5491156194690"; "011 ..." y "+54 11 ..." también (a los celulares les falta el 9).
 * Un número que no es de 10 dígitos locales ni empieza con 54 se deja como está (puede ser de otro país).
 */
export function toArgentineWhatsApp(phone: string): string {
  let d = normalizePhone(phone);
  if (d.startsWith("549")) return d;
  if (d.startsWith("54") && d.length === 12) return `549${d.slice(2)}`;
  if (d.startsWith("0")) d = d.slice(1);
  return d.length === 10 ? `549${d}` : d;
}

const LOCAL_MOBILE = /^[1-9]\d{9}$/;

/** Quita el «15» de los celulares escritos a la antigua («11 15 5555-0101» → «1155550101»). Solo si sobran exactamente 2 dígitos. */
function withoutMobile15(digits: string): string | null {
  for (const area of [2, 3, 4]) {
    if (digits.slice(area, area + 2) === "15" && digits.length === 12) return digits.slice(0, area) + digits.slice(area + 2);
  }
  return null;
}

/**
 * Celular argentino listo para WhatsApp (549 + 10 dígitos) o null si el número no alcanza para escribirle:
 * acepta «+54 9 11…», «54 11…», «011 15…», «11 5555-0101». No adivina: lo que no cierra a 10 dígitos locales queda afuera.
 */
export function argentineMobile(phone: string | null | undefined): string | null {
  if (!phone) return null;
  let d = normalizePhone(phone);
  if (d.startsWith("00")) d = d.slice(2);
  let local: string | null;
  if (d.startsWith("54")) {
    const rest = d.slice(2);
    local = rest.startsWith("9") && rest.length === 11 ? rest.slice(1) : rest.length === 10 ? rest : null;
  } else {
    if (d.startsWith("0")) d = d.slice(1);
    local = d.length === 10 ? d : withoutMobile15(d);
  }
  return local && LOCAL_MOBILE.test(local) ? `549${local}` : null;
}

/** Clave para comparar teléfonos entre fichas (los últimos 10 dígitos, como `clients.phone_digits`). */
export function phoneKey(phone: string | null | undefined): string | null {
  const digits = normalizePhone(phone ?? "");
  return digits.length >= MIN_DIGITS ? digits.slice(-COMPARE_DIGITS) : null;
}
