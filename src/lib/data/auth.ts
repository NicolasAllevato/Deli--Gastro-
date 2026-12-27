/**
 * Better Auth sobre D1 (decisión D2). NO está activo: nada lo importa fuera
 * de la capa y solo se usará tras el corte (fase 3).
 *
 * Seguridad:
 * - Cookies HttpOnly + Secure + SameSite=Lax, prefijo propio.
 * - Sesión de 7 días con rotación diaria (updateAge) y revocable en D1.
 * - `role` es campo adicional con input:false (G18): ni sign-up ni
 *   update-user lo aceptan; solo el servidor lo cambia.
 * - Rate limit persistido en D1 (vale entre isolates), más estricto en login,
 *   alta y recuperación. El PIN de repartidor usa pin-attempts.ts.
 * - Secreto BETTER_AUTH_SECRET obligatorio (Worker secret, >= 32 chars).
 * - CSRF: Better Auth valida Origin contra trustedOrigins; se suma al
 *   chequeo CSRF existente de la app.
 */
import { randomUUID } from "node:crypto";
import { betterAuth } from "better-auth";
import { captchaGuardPlugin } from "./auth-captcha-guard.ts";
import { demoModeFor } from "../demo/mode.ts";
import { courierSessionPlugin } from "./auth-courier.ts";
import { loginGuardPlugin } from "./auth-login-guard.ts";
import { resetRedirectFor } from "../auth/login-paths.ts";
import type { SqlDatabase } from "./sql.ts";

export interface AuthEnv {
  /** Binding D1 o, en tests, una base node:sqlite (Better Auth detecta ambos). */
  database: unknown;
  secret: string | undefined;
  baseURL: string;
  trustedOrigins?: string[];
  /**
   * Alta abierta por email. Default false: la app no tiene registro público (clientes y
   * repartidores los crea el servidor; los 7 usuarios copiados entran por "olvidé mi contraseña").
   */
  allowSignUp?: boolean;
  /** Envía el link de recuperación. Sin él, /request-password-reset responde igual pero no manda nada. */
  sendResetPassword?: (to: string, url: string) => Promise<void>;
  /**
   * Secreto de Cloudflare Turnstile (Worker secret TURNSTILE_SECRET_KEY). Con él, el login, el pedido del link de
   * recuperación y el reenvío del mail de confirmación exigen el token del widget (header x-captcha-response).
   * En producción (fuera de la demo) es obligatorio, igual que la site key.
   */
  turnstileSecret?: string;
  /** Site key pública de Turnstile: sin ella el widget no se muestra y nadie podría ingresar. */
  turnstileSiteKey?: string;
  /**
   * Confirmación de cuenta por mail: sin confirmar no se abre sesión con email y contraseña.
   * Solo afecta a quien tenga emailVerified=0: el personal (alta por el servidor) y los repartidores
   * (PIN, sin contraseña) nacen verificados, y la migración 0039 marca así a todos los existentes.
   */
  requireEmailVerification?: boolean;
  /** Envía el link de confirmación (alta y reenvío). */
  sendVerificationEmail?: (to: string, url: string) => Promise<void>;
  /** Saca el trabajo en segundo plano (Cloudflare `waitUntil`); sin él, Better Auth espera cada tarea. */
  backgroundTask?: (task: Promise<unknown>) => void;
  /**
   * Base SqlDatabase para el límite de 3 intentos del login (courier_pin_attempts). Sin ella el límite
   * no se activa (tests de otras capas); el runtime siempre la pasa.
   */
  loginAttemptsDb?: SqlDatabase;
  /** Corre al confirmar el correo, después de cerrar sesiones e invalidar la contraseña. Un fallo se registra y no rompe la confirmación. */
  onEmailConfirmed?: (userId: string) => Promise<void>;
  /** Solo tests: reemplaza fetch en la validación de Turnstile del login. */
  turnstileFetch?: typeof fetch;
}

export const AUTH_COOKIE_PREFIX = "opsyn";
export const SESSION_TTL_S = 7 * 24 * 60 * 60;
export const SESSION_ROTATE_S = 24 * 60 * 60;
export const MIN_PASSWORD = 10;
export const RESET_TOKEN_TTL_S = 15 * 60;
export const VERIFY_TOKEN_TTL_S = 60 * 60;

export function createAuth(env: AuthEnv) {
  if (!env.secret || env.secret.length < 32) {
    throw new Error("BETTER_AUTH_SECRET ausente o corto (>= 32 caracteres, como Worker secret)");
  }
  // Fallar cerrado: sin captcha configurado, producción no arranca en vez de dejar el ingreso abierto a bots.
  if (process.env.NODE_ENV === "production" && !demoModeFor(process.env) && (!env.turnstileSecret || !env.turnstileSiteKey)) {
    throw new Error("Faltan TURNSTILE_SECRET_KEY o NEXT_PUBLIC_TURNSTILE_SITE_KEY: sin Turnstile no se arranca en producción");
  }
  const turnstileHostnames = (env.trustedOrigins ?? [env.baseURL]).flatMap((o) => {
    try { return [new URL(o).hostname]; } catch { return []; }
  });
  const sendReset = env.sendResetPassword;
  const sendVerification = env.sendVerificationEmail;
  // Se completa después de crear la instancia (el hook de confirmación la necesita y no puede referenciarla en su propio inicializador).
  let afterConfirmed: (user: { id: string; email: string }) => Promise<void> = async () => undefined;
  const auth = betterAuth({
    database: env.database as never,
    secret: env.secret,
    baseURL: env.baseURL,
    trustedOrigins: env.trustedOrigins ?? [env.baseURL],
    emailAndPassword: {
      enabled: true,
      minPasswordLength: MIN_PASSWORD,
      maxPasswordLength: 128,
      autoSignIn: false,
      requireEmailVerification: env.requireEmailVerification === true,
      disableSignUp: !env.allowSignUp,
      // Link de un solo uso (Better Auth borra el token al canjearlo), vence a los 15 min y
      // al cambiar la contraseña se cierran todas las sesiones abiertas.
      resetPasswordTokenExpiresIn: RESET_TOKEN_TTL_S,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }) => {
        if (sendReset) await sendReset(user.email, url);
      },
      onPasswordReset: async ({ user }) => {
        await (await auth.$context).internalAdapter.updateUser(user.id, { welcome_pending: 0 });
      },
    },
    emailVerification: {
      // El alta y el reenvío manual (/send-verification-email, con tope de uso) mandan el link; vence a la hora.
      // El alta de clientes manda el mail ella misma, DESPUÉS de crear la ficha (src/lib/data/client-signup.ts).
      sendOnSignUp: false,
      // Sin ingreso automático: quien confirma el mail NO queda con sesión. Ver `afterEmailVerification`.
      autoSignInAfterVerification: false,
      afterEmailVerification: async (user) => afterConfirmed(user),
      expiresIn: VERIFY_TOKEN_TTL_S,
      sendVerificationEmail: async ({ user, url }) => {
        if (sendVerification) await sendVerification(user.email, url);
      },
    },
    user: {
      additionalFields: {
        role: { type: "string", required: false, defaultValue: "cliente", input: false },
        // Copiado de Supabase Auth en el corte a D1; el usuario no lo escribe por la API.
        phone: { type: "string", required: false, input: false },
        // Términos aceptados: lo escribe solo /api/legal/acceptances (antes app_metadata).
        legal_version: { type: "string", required: false, input: false },
        // Repartidor desactivado: sessionUser() lo rechaza aunque tenga una sesión vieja.
        banned: { type: "boolean", required: false, defaultValue: false, input: false },
        // Personal del local (migración 0018): rol (admin|gerente|cajero) y ajustes por sección en JSON.
        // Solo los escribe /api/admin/usuarios; el usuario no puede auto-otorgárselos por update-user.
        staff_role: { type: "string", required: false, input: false },
        permissions: { type: "string", required: false, input: false },
        // 1 = personal creado sin contraseña que todavía no eligió la suya (src/lib/data/staff-welcome.ts).
        welcome_pending: { type: "number", required: false, defaultValue: 0, input: false },
      },
    },
    session: {
      expiresIn: SESSION_TTL_S,
      updateAge: SESSION_ROTATE_S,
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      modelName: "rateLimit",
      window: 60,
      max: 60,
      customRules: {
        "/sign-in/email": { window: 60, max: 5 },
        "/sign-up/email": { window: 60, max: 3 },
        "/forget-password": { window: 300, max: 3 },
        "/request-password-reset": { window: 300, max: 3 },
        "/reset-password": { window: 300, max: 5 },
        "/send-verification-email": { window: 300, max: 3 },
      },
    },
    advanced: {
      ...(env.backgroundTask ? { backgroundTasks: { handler: env.backgroundTask } } : {}),
      useSecureCookies: true,
      cookiePrefix: AUTH_COOKIE_PREFIX,
      defaultCookieAttributes: { httpOnly: true, secure: true, sameSite: "lax", path: "/" },
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
    },
    plugins: [
      courierSessionPlugin(),
      ...(env.loginAttemptsDb
        ? [
            loginGuardPlugin({
              db: env.loginAttemptsDb,
              backgroundTask: env.backgroundTask,
              turnstile: {
                secret: env.turnstileSecret,
                hostnames: turnstileHostnames,
                fetchImpl: env.turnstileFetch,
              },
              // `auth` se asigna recién al terminar betterAuth(); el hook corre mucho después.
              requestReset: async (email) => {
                const found = await (await auth.$context).internalAdapter.findUserByEmail(email);
                await auth.api.requestPasswordReset({ body: { email, redirectTo: resetRedirectFor(found?.user) } });
              },
            }),
          ]
        : []),
      ...(env.turnstileSecret
        ? [captchaGuardPlugin({ secret: env.turnstileSecret, hostnames: turnstileHostnames, fetchImpl: env.turnstileFetch })]
        : []),
    ],
    // update-user permitiría a un repartidor cambiarse el nombre (su identidad) y hacerse pasar por otro; el personal lo cambia el servidor.
    disabledPaths: ["/update-user"],
    telemetry: { enabled: false },
  });

  /**
   * Toma de cuenta previa: quien se registró con el email de otra persona conoce la contraseña que puso. Al confirmarse
   * el email se cierra cualquier sesión, se invalida esa contraseña y se manda el link para que el dueño real elija la
   * suya (el mismo de "olvidé mi contraseña"). Hasta entonces nadie entra con la contraseña del alta.
   */
  afterConfirmed = async (user) => {
    const ctx = await auth.$context;
    let invalidated = false;
    try {
      await ctx.internalAdapter.deleteUserSessions(user.id);
      await ctx.internalAdapter.updatePassword(user.id, await ctx.password.hash(randomUUID() + randomUUID()));
      invalidated = true;
      const found = await ctx.internalAdapter.findUserByEmail(user.email);
      await auth.api.requestPasswordReset({ body: { email: user.email, redirectTo: resetRedirectFor(found?.user) } });
    } finally {
      // Con la contraseña del alta todavía vigente, quien la puso podría entrar a una cuenta ya unida a un WhatsApp ajeno.
      if (invalidated) {
        try {
          await env.onEmailConfirmed?.(user.id);
        } catch (error: unknown) {
          console.error("[auth] después de confirmar el correo", error instanceof Error ? error.message : "error");
        }
      }
    }
  };
  return auth;
}

export type Auth = ReturnType<typeof createAuth>;
