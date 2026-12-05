/**
 * Verificación server-side de Cloudflare Turnstile para el alta de clientes. Better Auth la aplica sola
 * a las rutas de /api/auth, pero el alta entra por una ruta propia (llama a `auth.api`), así que se
 * chequea acá. Sin secreto configurado: en producción FALLA CERRADO (no hay alta sin captcha verificable); solo en
 * desarrollo y tests se deja pasar.
 */
const VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const TIMEOUT_MS = 8_000;

export async function verifyTurnstile(
  secret: string | undefined,
  token: string | null,
  ip: string | null,
  fetchImpl: typeof fetch = fetch,
  nodeEnv: string | undefined = process.env.NODE_ENV,
): Promise<boolean> {
  if (!secret) return nodeEnv !== "production";
  if (!token) return false;
  try {
    const body = new URLSearchParams({ secret, response: token });
    if (ip) body.set("remoteip", ip);
    const res = await fetchImpl(VERIFY_URL, { method: "POST", body, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return false;
    const json = (await res.json()) as { success?: boolean };
    return json.success === true;
  } catch {
    return false;
  }
}
