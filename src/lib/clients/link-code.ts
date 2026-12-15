/**
 * Código para vincular el WhatsApp con la cuenta del portal. Sin dependencias de Next ni de Node: lo importan la app y el Worker del bot.
 * El código en claro vive solo en la pantalla de quien lo pidió y en el mensaje de WhatsApp: en la base va únicamente su HMAC.
 */
import { argentineMobile } from "../whatsapp/phone.ts";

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

/** Un solo plazo para el número reciclado: la ficha de origen sin actividad (pedido o asiento) desde hace más días no se mueve a la cuenta. */
export const LINK_STALE_DAYS = 180;
/** Desde que el cliente responde VINCULAR en WhatsApp, el portal puede confirmar durante este tiempo. */
export const LINK_CONFIRM_WINDOW_MS = 30 * 60_000;
export const LINK_REMINDER = "Para unir tu cuenta escribí VINCULAR. Si no la reconocés, escribí NO.";

/** La migración 0046 todavía no está aplicada: columna o tabla inexistente (el código nuevo no puede romper lo que ya anda). */
export function isMissingLinkSchema(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /no such (column|table)|columna desconocida|42703|unknown column/i.test(message);
}

// El remitente de WhatsApp solo se vincula si es un celular argentino completo: la cola de 10 dígitos no alcanza (otro país la puede repetir).
const AR_SENDER = /^54(9)?[1-9]\d{9}$/;

/** Los 10 dígitos nacionales del remitente si su número (con país) es argentino; null si no. */
export function arSenderTail(clientPhone: string | null | undefined): string | null {
  const digits = (clientPhone ?? "").replace(/\D/g, "");
  return AR_SENDER.test(digits) ? digits.slice(-10) : null;
}

/** Las dos formas con que WhatsApp entrega un mismo celular argentino: con y sin el 9. */
export function arSenderNumbers(tail: string): [string, string] {
  return [`549${tail}`, `54${tail}`];
}

/** ¿El teléfono guardado en una ficha es el del remitente? Un remitente argentino compara los 10 dígitos nacionales; cualquier otro, el número exacto. */
export function sameWhatsappNumber(stored: string | null | undefined, sender: string): boolean {
  const senderDigits = sender.replace(/\D/g, "");
  const tail = arSenderTail(senderDigits);
  if (tail) return argentineMobile(stored)?.slice(-10) === tail;
  return senderDigits.length > 0 && (stored ?? "").replace(/\D/g, "") === senderDigits;
}

const normalizeWord = (line: string): string =>
  line.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();

function wordOf(line: string): "vincular" | "si" | "no" | "desvincular" | null {
  const clean = normalizeWord(line);
  if (clean === "vincular") return "vincular";
  if (clean === "desvincular") return "desvincular";
  if (/^(si|sii+|es mia|si es mia)$/.test(clean)) return "si";
  if (/^(no|nop|no es mia|no la reconozco|no es mi cuenta)$/.test(clean)) return "no";
  return null;
}

export type LinkIntent =
  | { kind: "code"; code: string }
  | { kind: "answer"; answer: "yes" | "no" | "soft" }
  | { kind: "unlink" };

/**
 * Qué quiere decir el turno (una ráfaga llega unida por saltos de línea y los audios con «[audio] »). Se mira línea por línea:
 * un código vale aunque haya más texto; las respuestas (VINCULAR, NO, SÍ) y DESVINCULAR solo si TODAS las líneas lo son (las repetidas colapsan).
 * Un NO gana a cualquier otra cosa; VINCULAR es el único que confirma; un SÍ suelto es `soft` (solo se le recuerda qué escribir).
 */
export function parseLinkIntent(text: string): LinkIntent | null {
  const lines = text.normalize("NFKC").split(/\r?\n/).map((l) => l.replace(/^\s*\[audio\]\s*/i, "").trim()).filter(Boolean);
  if (lines.length === 0) return null;
  const codes = lines.map(parseLinkMessage).filter((c): c is string => c !== null);
  if (codes.length > 0) return { kind: "code", code: codes[codes.length - 1] };
  const words = lines.map(wordOf);
  if (words.some((w) => w === null)) return null;
  const set = new Set(words);
  if (set.has("desvincular")) return set.size === 1 ? { kind: "unlink" } : null;
  if (set.has("no")) return { kind: "answer", answer: "no" };
  if (set.has("vincular")) return { kind: "answer", answer: "yes" };
  return { kind: "answer", answer: "soft" };
}

/** ¿El texto saliente del bot es la pregunta de vinculación (o su recordatorio)? VINCULAR suelto, no DESVINCULAR. */
export function isLinkQuestionBody(body: string | null | undefined): boolean {
  return /(?<![A-ZÁÉÍÓÚ])VINCULAR(?![A-ZÁÉÍÓÚ])/.test(body ?? "");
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
