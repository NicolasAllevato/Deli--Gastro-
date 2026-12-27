import { NextRequest, NextResponse } from "next/server";
import { rateLimit, getClientIp } from "@/utils/rate-limit";
import { authBaseURL, clientSignupApp, trustedOriginsFor, usesD1 } from "@/lib/data";
import { clientSignupSchema, normalizeArPhone } from "@/lib/clients/signup-schema";
import { verifyTurnstileStrict } from "@/lib/auth/turnstile";
import { sendVerificationEmail } from "@/lib/email/auth-mail";
import { signupRequestRejection } from "@/lib/clients/signup-guard";
import { verifyWaSignupToken } from "@/lib/clients/wa-signup-token";
import { withMinDuration } from "@/lib/clients/min-duration";

const GLOBAL_SIGNUPS_PER_HOUR = 30;
/** Piso de duración: el alta nueva (hash, inserts) y la de un email ya registrado tardan lo mismo para quien mira el reloj. */
const MIN_SIGNUP_MS = 700;

/**
 * Registro público de clientes del portal. Valida en el servidor, verifica el captcha, crea la
 * cuenta (rol "cliente") y su ficha, y manda el mail de confirmación. Responde siempre lo mismo exista o no
 * el email, para no revelar qué cuentas hay.
 */
export async function POST(req: NextRequest) {
  if (!usesD1()) return NextResponse.json({ error: "No encontrado" }, { status: 404 });
  const rejected = signupRequestRejection(req.headers, req.method);
  if (rejected) return NextResponse.json({ error: rejected.error }, { status: rejected.status });
  const ip = getClientIp(req);
  // 5 altas cada 10 minutos por IP, además del tope global de más abajo.
  if (!(await rateLimit(`registro:${ip}`, 5, 10 * 60_000))) {
    return NextResponse.json({ error: "Demasiados intentos. Probá de nuevo en unos minutos." }, { status: 429 });
  }

  const body = await req.json().catch(() => null);
  const parsed = clientSignupSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Datos inválidos" }, { status: 400 });
  }

  const secret = process.env.TURNSTILE_SECRET_KEY?.trim();
  // Sin secreto solo se deja pasar fuera de producción (desarrollo y tests); en producción falla cerrado.
  const human = secret
    ? await verifyTurnstileStrict(secret, req.headers.get("x-captcha-response")?.trim() || null, ip, {
        hostnames: trustedOriginsFor(authBaseURL()).map((o) => new URL(o).hostname),
        action: "registro",
      })
    : process.env.NODE_ENV !== "production";
  if (!human) {
    return NextResponse.json({ error: "No pudimos verificar que sos humano. Probá de nuevo.", captcha: true }, { status: 400 });
  }

  // Último filtro: solo las altas válidas y con captcha gastan el tope global (si no, 30 pedidos vacíos apagan el registro).
  // Corta el goteo distribuido que el límite por IP no ve.
  if (!(await rateLimit("registro:global", GLOBAL_SIGNUPS_PER_HOUR, 60 * 60_000))) {
    return NextResponse.json({ error: "Hay muchas altas en este momento. Probá de nuevo más tarde." }, { status: 429 });
  }

  // Un token inválido o vencido no da error (no revela nada): el registro sigue como uno normal. El teléfono del token manda sobre el del formulario.
  const verified = parsed.data.wa ? await verifyWaSignupToken(process.env.BOT_INTERNAL_SECRET?.trim() ?? "", parsed.data.wa) : null;
  const waPhone = verified && normalizeArPhone(verified) ? verified : null;
  const input = waPhone ? { ...parsed.data, telefono: waPhone } : parsed.data;
  const result = await withMinDuration(MIN_SIGNUP_MS, () => clientSignupApp.register(input, sendVerificationEmail, waPhone, waPhone ? parsed.data.wa ?? null : null));
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ ok: true }, { status: 201 });
}
