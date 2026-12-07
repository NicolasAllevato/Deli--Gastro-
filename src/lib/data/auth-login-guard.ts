/**
 * Plugin de Better Auth: límite de 3 intentos en /sign-in/email (ver login-attempts.ts).
 * - Contador por mail+IP (máx. 3) y por mail solo (máx. 10 en 15 min): nadie bloquea la cuenta de otro desde su IP.
 * - before: cuenta el intento (atómico); con bloqueo vigente o tope superado, rechaza sin verificar.
 * - after: SOLO un login real (con sesión) o el 403 EMAIL_NOT_VERIFIED (contraseña correcta) limpian el
 *   contador; cualquier otro error no. El 3.er fallo (o el 10.º por mail) manda el mail de recuperación
 *   (máx. 1 cada 30 min; si la cuenta no existe Better Auth no envía nada) y responde el mismo mensaje.
 * - /reset-password con éxito borra los contadores de esa cuenta.
 */
import { APIError, createAuthMiddleware } from "better-auth/api";
import type { BetterAuthPlugin } from "better-auth";
import type { SqlDatabase } from "./sql.ts";
import { CAPTCHA_REQUIRED, LOGIN_BLOCKED_MESSAGE } from "../auth/login-blocked.ts";
import { verifyTurnstileStrict } from "../auth/turnstile.ts";
import { getClientIp } from "../../utils/client-ip.ts";
import {
  LOGIN_ANY_MAX_FAILURES,
  LOGIN_MAX_FAILURES,
  claimResetMailQuota,
  clearAllLoginAttempts,
  clearLoginAttempts,
  releaseAnyAttempt,
  countLoginAttempt,
  isLoginLocked,
  peekAnyFailures,
  type LoginCounts,
} from "./login-attempts.ts";

const SIGN_IN = "/sign-in/email";
const RESET = "/reset-password";
const EMAIL_NOT_VERIFIED_CODE = "EMAIL_NOT_VERIFIED";

export interface LoginGuardOptions {
  db: SqlDatabase;
  /** Pide el mail de recuperación de la cuenta (mismo flujo que /recuperar). */
  requestReset: (email: string) => Promise<void>;
  backgroundTask?: (task: Promise<unknown>) => void;
  /**
   * Turnstile condicional: con >= 3 fallos del mail en la ventana se exige `x-captcha-response`, validado a mano
   * (success + hostname + action). Sin `secret` o sin `siteKey` no se exige: sin site key el navegador no puede
   * mostrar el widget y el usuario quedaría bloqueado.
   */
  turnstile?: { secret?: string; siteKey?: string; hostnames: string[]; fetchImpl?: typeof fetch };
}

export const LOGIN_CAPTCHA_ACTION = "login";
/** Fallos del mail (cualquier IP) a partir de los cuales el login exige captcha. */
export const LOGIN_CAPTCHA_AFTER = 3;

let warnedMissingSiteKey = false;
function warnMissingSiteKey(): void {
  if (warnedMissingSiteKey) return;
  warnedMissingSiteKey = true;
  console.warn("[auth] hay TURNSTILE_SECRET_KEY pero falta NEXT_PUBLIC_TURNSTILE_SITE_KEY: el login no exige captcha");
}

const blocked = () => new APIError("TOO_MANY_REQUESTS", { message: LOGIN_BLOCKED_MESSAGE });

function emailOf(body: unknown): string | null {
  const email = (body as { email?: unknown } | null)?.email;
  return typeof email === "string" && email.trim() ? email : null;
}

function ipOf(ctx: { request?: Request; headers?: Headers }): string {
  if (ctx.request) return getClientIp(ctx.request);
  return getClientIp(new Request("http://local.invalid", { headers: ctx.headers }));
}

/** Login real: respuesta de éxito con usuario y sesión (no un error ni una excepción). */
function isRealLogin(returned: unknown): boolean {
  return !!returned && typeof returned === "object" && !(returned instanceof Error) && "user" in returned && "token" in returned;
}

function isEmailNotVerified(returned: unknown): boolean {
  if (!(returned instanceof APIError) || returned.statusCode !== 403) return false;
  return (returned.body as { code?: string } | undefined)?.code === EMAIL_NOT_VERIFIED_CODE;
}

type GuardCtx = { opsynLogin?: LoginCounts & { ip: string }; opsynResetUserId?: string };

export function loginGuardPlugin(opts: LoginGuardOptions): BetterAuthPlugin {
  const { db } = opts;

  async function sendRecovery(email: string, ip: string): Promise<void> {
    const task = (async () => {
      try {
        if (await claimResetMailQuota(db, email, ip)) await opts.requestReset(email);
      } catch (error) {
        console.error("[auth] mail de recuperación tras bloqueo:", error);
      }
    })();
    if (opts.backgroundTask) opts.backgroundTask(task);
    else await task;
  }

  /** Captcha según el contador del mail solo: igual exista o no la cuenta. Falla sin verificar contraseña ni contar. */
  async function requireCaptcha(ctx: { request?: Request; headers?: Headers }, email: string, ip: string): Promise<void> {
    const t = opts.turnstile;
    if (!t?.secret) return;
    if (!t.siteKey) {
      warnMissingSiteKey();
      return;
    }
    if ((await peekAnyFailures(db, email)) < LOGIN_CAPTCHA_AFTER) return;
    const token = (ctx.request?.headers ?? ctx.headers)?.get("x-captcha-response")?.trim() || null;
    const ok = await verifyTurnstileStrict(
      t.secret,
      token,
      ip,
      { hostnames: t.hostnames, action: LOGIN_CAPTCHA_ACTION },
      t.fetchImpl,
    );
    if (!ok) throw new APIError("UNAUTHORIZED", { message: "Verificá que sos humano para continuar.", code: CAPTCHA_REQUIRED });
  }

  return {
    id: "opsyn-login-guard",
    hooks: {
      before: [
        {
          matcher: (ctx) => ctx.path === SIGN_IN,
          handler: createAuthMiddleware(async (ctx) => {
            const email = emailOf(ctx.body);
            if (!email) return;
            const ip = ipOf(ctx);
            if (ip === "unknown") console.warn("[auth] login sin IP confiable (falta cf-connecting-ip): contador por mail");
            if (await isLoginLocked(db, email, ip)) throw blocked();
            await requireCaptcha(ctx, email, ip);
            const counts = await countLoginAttempt(db, email, ip);
            // El tope por mail solo no impide verificar: la contraseña correcta del dueño siempre entra (si su mail+IP no está bloqueada).
            if (counts.pair > LOGIN_MAX_FAILURES) throw blocked();
            return { context: { opsynLogin: { ...counts, ip } } } as never;
          }),
        },
        {
          // El token se borra al canjearlo: el usuario hay que leerlo antes.
          matcher: (ctx) => ctx.path === RESET,
          handler: createAuthMiddleware(async (ctx) => {
            const token = (ctx.body as { token?: unknown } | null)?.token ?? (ctx.query as { token?: unknown } | undefined)?.token;
            if (typeof token !== "string" || !token) return;
            try {
              const found = await ctx.context.internalAdapter.findVerificationValue(`reset-password:${token}`);
              return found?.value ? ({ context: { opsynResetUserId: found.value } } as never) : undefined;
            } catch {
              return;
            }
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) => ctx.path === SIGN_IN,
          handler: createAuthMiddleware(async (ctx) => {
            const email = emailOf(ctx.body);
            const attempt = (ctx as unknown as GuardCtx).opsynLogin;
            if (!email || !attempt) return;
            const returned = ctx.context.returned;
            // Solo un login real (o la contraseña correcta con el mail sin confirmar) limpia el contador.
            if (isRealLogin(returned) || isEmailNotVerified(returned)) {
              await clearLoginAttempts(db, email, attempt.ip);
              await releaseAnyAttempt(db, email, attempt.any === LOGIN_ANY_MAX_FAILURES);
              return;
            }
            if (!(returned instanceof APIError) || returned.statusCode !== 401) return;
            if (attempt.pair < LOGIN_MAX_FAILURES && attempt.any < LOGIN_ANY_MAX_FAILURES) return;
            await sendRecovery(email, attempt.ip);
            throw blocked();
          }),
        },
        {
          matcher: (ctx) => ctx.path === RESET,
          handler: createAuthMiddleware(async (ctx) => {
            const userId = (ctx as unknown as GuardCtx).opsynResetUserId;
            if (!userId || ctx.context.returned instanceof Error) return;
            const user = await ctx.context.internalAdapter.findUserById(userId);
            if (user?.email) await clearAllLoginAttempts(db, user.email);
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}
