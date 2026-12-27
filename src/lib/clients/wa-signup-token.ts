/**
 * Token del link de registro que manda el bot al confirmar un pedido: prueba que el teléfono es el del chat de WhatsApp
 * (el del formulario web no está verificado). Sin dependencias de Next ni de Node: lo importan la app y el Worker del bot.
 * Formato: base64url("<+E164>|<vence en segundos Unix>") + "." + base64url(HMAC-SHA256).
 */
export const WA_SIGNUP_TOKEN_TTL_MS = 24 * 60 * 60_000;
const E164 = /^\+\d{8,15}$/;
const enc = new TextEncoder();

// El prefijo separa estas firmas de cualquier otro uso del mismo secreto compartido.
const message = (payload: string): Uint8Array<ArrayBuffer> => enc.encode(`wa-signup:${payload}`) as Uint8Array<ArrayBuffer>;

const toB64Url = (bytes: Uint8Array): string => {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

function fromB64Url(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  try {
    const bin = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

const hmacKey = (secret: string, usage: "sign" | "verify"): Promise<CryptoKey> =>
  crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [usage]);

/** Cuándo se emitió el token (vence a las 24 h de emitido), sin verificar la firma: quien llama ya la verificó. null si no tiene la forma. */
export function waTokenIssuedAt(token: string): number | null {
  const bytes = fromB64Url(token.split(".")[0] ?? "");
  const exp = Number((bytes ? new TextDecoder().decode(bytes) : "").split("|")[1]);
  return Number.isFinite(exp) && exp > 0 ? exp * 1000 - WA_SIGNUP_TOKEN_TTL_MS : null;
}

/** Token para ese teléfono (dígitos con o sin «+»); null si el secreto falta o el teléfono no es E.164. */
export async function signWaSignupToken(secret: string, phone: string, nowMs: number = Date.now()): Promise<string | null> {
  const e164 = `+${phone.replace(/\D/g, "")}`;
  if (!secret || !E164.test(e164)) return null;
  const payload = toB64Url(enc.encode(`${e164}|${Math.floor((nowMs + WA_SIGNUP_TOKEN_TTL_MS) / 1000)}`));
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret, "sign"), message(payload)));
  return `${payload}.${toB64Url(sig)}`;
}

/** Teléfono E.164 del token si la firma es válida y no venció; null en cualquier otro caso. */
export async function verifyWaSignupToken(secret: string, token: string, nowMs: number = Date.now()): Promise<string | null> {
  if (!secret || token.length > 200) return null;
  const [payload, sig, ...rest] = token.split(".");
  if (!payload || !sig || rest.length > 0) return null;
  const sigBytes = fromB64Url(sig);
  const payloadBytes = fromB64Url(payload);
  if (!sigBytes || !payloadBytes) return null;
  // El último carácter base64url tiene bits sin usar: otra escritura de la misma firma sería un segundo token válido.
  if (toB64Url(sigBytes) !== sig) return null;
  // crypto.subtle.verify compara en tiempo constante.
  const valid = await crypto.subtle.verify("HMAC", await hmacKey(secret, "verify"), sigBytes, message(payload));
  if (!valid) return null;
  const [phone, exp] = new TextDecoder().decode(payloadBytes).split("|");
  if (!phone || !E164.test(phone) || !/^\d{1,12}$/.test(exp ?? "")) return null;
  return Number(exp) * 1000 > nowMs ? phone : null;
}
