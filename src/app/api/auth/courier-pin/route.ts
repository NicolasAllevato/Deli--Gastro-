import { NextRequest, NextResponse } from "next/server";
import { rejectCrossOrigin } from "@/lib/auth/requireRole";
import { z } from "zod";
import { createAdminClient } from "@/utils/db/admin";
import { rateLimit, getClientIp } from "@/utils/rate-limit";
import { startCourierSession } from "@/lib/courier-auth";
import { authBaseURL, courierLoginLock, lockedMessage, trustedOriginsFor } from "@/lib/data";
import { finishCourierLogin } from "@/lib/auth/courier-login-flow";
import { findCourierByPin, pinSchema } from "@/lib/courier-pins";
import { verifyTurnstileStrict } from "@/lib/auth/turnstile";
import { isDemoMode } from "@/lib/demo/mode";

// Ingreso del repartidor solo con su PIN de 6 dígitos, con Turnstile verificado antes de gastar un intento.
// Los límites cortan la prueba de PIN por fuerza bruta: por IP, por dispositivo y global.
// Cuenta también los ingresos correctos: con menos, los repartidores que entran desde el mismo wifi del local se bloquean.
const PER_IP = { max: 15, windowMs: 15 * 60_000 };
const PER_DEVICE = { max: 5, windowMs: 15 * 60_000 };
const GLOBAL = { max: 60, windowMs: 15 * 60_000 };

const bodySchema = z.object({ pin: pinSchema });
const deviceSchema = z.string().uuid();

/** Un token inválido no cuenta como intento de PIN: se responde antes de los límites y del bloqueo. */
async function rejectWithoutCaptcha(req: NextRequest): Promise<NextResponse | null> {
  if (isDemoMode()) return null;
  const secret = process.env.TURNSTILE_SECRET_KEY?.trim();
  const hostnames = trustedOriginsFor(authBaseURL()).map((o) => new URL(o).hostname);
  const ok =
    !!secret &&
    (await verifyTurnstileStrict(secret, req.headers.get("x-captcha-response")?.trim() || null, getClientIp(req), {
      hostnames,
      action: "courier-pin",
    }));
  return ok ? null : NextResponse.json({ error: "No pudimos verificar que sos humano. Probá de nuevo.", captcha: true }, { status: 400 });
}

export async function POST(req: NextRequest) {
  const crossOrigin = rejectCrossOrigin(req);
  if (crossOrigin) return crossOrigin;

  const captchaError = await rejectWithoutCaptcha(req);
  if (captchaError) return captchaError;

  const tooMany = NextResponse.json(
    { error: "Demasiados intentos. Esperá 15 minutos o pedile ayuda al local." },
    { status: 429 },
  );
  if (!(await rateLimit(`courier-pin:${getClientIp(req)}`, PER_IP.max, PER_IP.windowMs))) return tooMany;
  const device = deviceSchema.safeParse(req.headers.get("x-device-id"));
  if (device.success && !(await rateLimit(`courier-pin:dev:${device.data}`, PER_DEVICE.max, PER_DEVICE.windowMs))) return tooMany;
  if (!(await rateLimit("courier-pin:global", GLOBAL.max, GLOBAL.windowMs))) return tooMany;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "El PIN tiene que tener 6 números." }, { status: 400 });

  try {
    const lock = await courierLoginLock(getClientIp(req), device.success ? device.data : undefined);
    const state = await lock.reserve();
    if (state.locked) {
      return NextResponse.json(
        { error: lockedMessage(state.retryAfterSec) },
        { status: 429, headers: { "Retry-After": String(state.retryAfterSec) } },
      );
    }

    const courier = await findCourierByPin(createAdminClient(), parsed.data.pin);
    if (!courier) return NextResponse.json({ error: "PIN incorrecto." }, { status: 401 });

    const error = await finishCourierLogin(lock, () => startCourierSession(courier.userId));
    if (error) return NextResponse.json({ error }, { status: 500 });
    return NextResponse.json({ ok: true, home: "/repartidor" });
  } catch (error: unknown) {
    console.error("[auth/courier-pin]", error);
    return NextResponse.json({ error: "No pudimos verificar el PIN. Probá de nuevo." }, { status: 500 });
  }
}
