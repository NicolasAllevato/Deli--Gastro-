/**
 * Plugin de Better Auth: Turnstile en los endpoints públicos que mandan mails. Reemplaza al plugin `captcha`
 * porque ese valida solo `success`; acá además se exige hostname y action (un token de otro formulario no sirve).
 * Solo corre con pedidos HTTP: sin request es una llamada interna del servidor (mail tras el bloqueo del login).
 */
import { APIError, createAuthMiddleware } from "better-auth/api";
import type { BetterAuthPlugin } from "better-auth";
import { verifyTurnstileStrict } from "../auth/turnstile.ts";
import { getClientIp } from "../../utils/client-ip.ts";

/** Endpoint → action del widget que genera el token. El reenvío del mail de confirmación sale del formulario de login. */
export const CAPTCHA_ACTIONS: Record<string, string> = {
  "/request-password-reset": "recuperar",
  "/forget-password": "recuperar",
  "/send-verification-email": "login",
};

export interface CaptchaGuardOptions {
  secret: string;
  hostnames: string[];
  fetchImpl?: typeof fetch;
}

export function captchaGuardPlugin(opts: CaptchaGuardOptions): BetterAuthPlugin {
  return {
    id: "opsyn-captcha-guard",
    hooks: {
      before: [
        {
          matcher: (ctx) => !!ctx.path && ctx.path in CAPTCHA_ACTIONS,
          handler: createAuthMiddleware(async (ctx) => {
            if (!ctx.request) return;
            const token = ctx.request.headers.get("x-captcha-response")?.trim() || null;
            const ok = await verifyTurnstileStrict(
              opts.secret,
              token,
              getClientIp(ctx.request),
              { hostnames: opts.hostnames, action: CAPTCHA_ACTIONS[ctx.path] },
              opts.fetchImpl,
            );
            if (!ok) throw new APIError("BAD_REQUEST", { message: "Verificá que sos humano para continuar." });
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}
