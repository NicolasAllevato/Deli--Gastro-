/**
 * Código para vincular el WhatsApp con la cuenta del portal. Sin dependencias de Next ni de Node: lo importan la app y el Worker del bot.
 * El código en claro vive solo en la pantalla de quien lo pidió y en el mensaje de WhatsApp: en la base va únicamente su HMAC.
 */

/** Sin caracteres ambiguos (0/O, 1/I/L). 31 símbolos × 8 posiciones ≈ 39 bits. */
export const LINK_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const LINK_CODE_LENGTH = 8;
export const LINK_CODE_TTL_MS = 15 * 60_000;
/** Desde que el bot pregunta «¿es tu cuenta?» hay este tiempo para responder SÍ o NO. */
export const LINK_ANSWER_WINDOW_MS = 10 * 60_000;
export const LINK_MESSAGE_PREFIX = "Vincular mi cuenta:";

/** Código nuevo con `random` (por defecto crypto.getRandomValues); descarta valores sesgados para que todos los símbolos sean equiprobables. */
export function generateLinkCode(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  const limit = 256 - (256 % LINK_CODE_ALPHABET.length);
  let out = "";
  while (out.length < LINK_CODE_LENGTH) {
    for (const byte of random(LINK_CODE_LENGTH * 2)) {
      if (byte < limit && out.length < LINK_CODE_LENGTH) out += LINK_CODE_ALPHABET[byte % LINK_CODE_ALPHABET.length];
    }
  }
  return out;
}

export function linkMessageText(code: string): string {
  return `${LINK_MESSAGE_PREFIX} ${code}`;
}

const MESSAGE = /^\s*vincular\s+mi\s+cuenta\s*:?\s*([a-z0-9][a-z0-9 \-]{6,14}[a-z0-9])\s*[.!]?\s*$/i;

/**
 * Código dentro de un mensaje «Vincular mi cuenta: XXXXXXXX» (mayúsculas y espacios tolerados). Solo si el mensaje ENTERO es eso y el código
 * tiene exactamente 8 símbolos del alfabeto: cualquier otro texto no se interpreta (va al flujo normal).
 */
export function parseLinkMessage(text: string): string | null {
  const m = MESSAGE.exec(text.normalize("NFKC"));
  if (!m) return null;
  const code = m[1].replace(/[\s-]/g, "").toUpperCase();
  return code.length === LINK_CODE_LENGTH && [...code].every((c) => LINK_CODE_ALPHABET.includes(c)) ? code : null;
}

/** Respuesta entera «sí» o «no» (con o sin tilde, signos o mayúsculas). Cualquier otra cosa devuelve null. */
export function parseYesNo(text: string): "yes" | "no" | null {
  const clean = text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();
  if (/^(si|sii+|es mia|si es mia)$/.test(clean)) return "yes";
  if (/^(no|nop|no es mia|no la reconozco|no es mi cuenta)$/.test(clean)) return "no";
  return null;
}

const enc = new TextEncoder();
const hex = (buf: ArrayBuffer): string => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

/** HMAC-SHA256 del código normalizado con un secreto del servidor (sin él, solo la etiqueta fija: igual vence en 15 minutos). */
export async function hashLinkCode(code: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(`link-code:v1:${secret}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(code.toUpperCase())));
}

/** «Juan Pérez Gómez» → «Juan P.»; un solo nombre queda tal cual. Nunca el apellido entero. */
export function shortName(name: string | null | undefined): string {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "tu cuenta";
  const first = parts[0].slice(0, 20);
  return parts.length === 1 ? first : `${first} ${[...parts[1]][0].toUpperCase()}.`;
}

/** «juan@correo.com» → «j•••@correo.com». */
export function maskAccountEmail(email: string | null | undefined): string {
  const e = (email ?? "").trim();
  const at = e.lastIndexOf("@");
  if (at < 1) return "•••";
  return `${[...e][0]}•••${e.slice(at)}`;
}

/** Últimos 4 dígitos: «•••• 1234». */
export function maskLinkedPhone(phone: string | null | undefined): string {
  const digits = (phone ?? "").replace(/\D/g, "");
  return digits.length >= 4 ? `•••• ${digits.slice(-4)}` : "••••";
}

/** Número de cliente para mostrar: 123 → «000123». */
export function formatClientNumber(n: number | null | undefined): string | null {
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? String(n).padStart(6, "0") : null;
}
