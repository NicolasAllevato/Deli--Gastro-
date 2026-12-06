/**
 * Plugin de Better Auth: límite de 3 intentos en /sign-in/email (ver login-attempts.ts).
 * - before: cuenta el intento (atómico); con la cuenta ya bloqueada o más de 3 intentos, rechaza sin verificar.
 * - after: login OK limpia el contador; el 3.º fallo manda el mail de recuperación (máx. 1 cada 30 min;
 *   si la cuenta no existe Better Auth no envía nada) y responde el mismo mensaje exista o no.
 */
import { APIError, createAuthMiddleware } from "better-auth/api";
import type { BetterAuthPlugin } from "better-auth";
import type { SqlDatabase } from "./sql.ts";
import { LOGIN_BLOCKED_MESSAGE } from "../auth/login-blocked.ts";
import {
  LOGIN_MAX_FAILURES,
  claimResetMail,
  clearLoginAttempts,
  countLoginAttempt,
  isLoginLocked,
} from "./login-attempts.ts";

const SIGN_IN = "/sign-in/email";

export interface LoginGuardOptions {
  db: SqlDatabase;
  /** Pide el mail de recuperación de la cuenta (mismo flujo que /recuperar). */
  requestReset: (email: string) => Promise<void>;
  backgroundTask?: (task: Promise<unknown>) => void;
}

const blocked = () => new APIError("TOO_MANY_REQUESTS", { message: LOGIN_BLOCKED_MESSAGE });

function emailOf(body: unknown): string | null {
  const email = (body as { email?: unknown } | null)?.email;
  return typeof email === "string" && email.trim() ? email : null;
}

export function loginGuardPlugin(opts: LoginGuardOptions): BetterAuthPlugin {
  const { db } = opts;

  async function sendRecovery(email: string): Promise<void> {
    const task = (async () => {
      try {
        if (await claimResetMail(db, email)) await opts.requestReset(email);
      } catch (error) {
        console.error("[auth] mail de recuperación tras bloqueo:", error);
      }
    })();
    if (opts.backgroundTask) opts.backgroundTask(task);
    else await task;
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
            if (await isLoginLocked(db, email)) throw blocked();
            const failures = await countLoginAttempt(db, email);
            if (failures > LOGIN_MAX_FAILURES) throw blocked();
            return { context: { opsynLoginAttempt: failures } } as never;
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) => ctx.path === SIGN_IN,
          handler: createAuthMiddleware(async (ctx) => {
            const email = emailOf(ctx.body);
            const attempt = (ctx as unknown as { opsynLoginAttempt?: number }).opsynLoginAttempt;
            if (!email || attempt === undefined) return;
            const returned = ctx.context.returned;
            const status = returned instanceof APIError ? returned.statusCode : undefined;
            // Sin error, o 403 (contraseña correcta pero mail sin confirmar): la contraseña era válida.
            if (status === undefined || status === 403) {
              await clearLoginAttempts(db, email);
              return;
            }
            if (status !== 401 || attempt < LOGIN_MAX_FAILURES) return;
            await sendRecovery(email);
            throw blocked();
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}
