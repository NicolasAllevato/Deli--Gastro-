import type { SupabaseClient, User } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { clearAnalystChats } from "@/lib/reports/analyst-chat-storage";
import { createFakeClient, type DemoTransport } from "@/lib/demo/fake-client";
import { rejectTableAccess } from "@/lib/session-no-tables";
import { CAPTCHA_REQUIRED, LOGIN_BLOCKED_MESSAGE } from "@/lib/auth/login-blocked";

/** Mensaje que devuelve `signIn` cuando falta confirmar el mail de la cuenta. */
export const EMAIL_NOT_VERIFIED = "EMAIL_NOT_VERIFIED";

/**
 * Cliente del navegador (etapa 3): solo sesión, contra Better Auth en
 * /api/auth. Los datos se piden a las rutas /api de la app: no accede a tablas (sin RLS en D1). Lo que devuelve getUser es para mostrar: la autorización la
 * decide siempre el servidor.
 */
export function createD1BrowserClient(): SupabaseClient<Database> {
  const post = (path: string, body: unknown, extraHeaders: Record<string, string> = {}) =>
    fetch(`/api/auth${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...extraHeaders },
      credentials: "same-origin",
      body: JSON.stringify(body),
    });

  const transport: DemoTransport = {
    execute: rejectTableAccess,
    async getUser() {
      const res = await fetch("/api/auth/get-session", { cache: "no-store", credentials: "same-origin" });
      if (!res.ok) return null;
      const json = (await res.json().catch(() => null)) as { user?: { id: string; email: string; name?: string; role?: string } } | null;
      const u = json?.user;
      if (!u) return null;
      return {
        id: u.id,
        email: u.email,
        app_metadata: { role: u.role },
        user_metadata: u.name ? { name: u.name } : {},
        aud: "authenticated",
        created_at: "",
      } as unknown as User;
    },
    async signIn(email, password, captchaToken, rememberMe) {
      // Better Auth: rememberMe false deja una cookie de sesión que se borra al cerrar el navegador.
      const res = await post("/sign-in/email", { email, password, ...(rememberMe === false ? { rememberMe: false } : {}) }, captchaToken ? { "x-captcha-response": captchaToken } : {});
      if (res.ok) return { error: null };
      // Solo el código EMAIL_NOT_VERIFIED de Better Auth (no cualquier 403) marca la cuenta como sin confirmar.
      const body = (await res.json().catch(() => null)) as { code?: string; message?: string } | null;
      const notVerified = res.status === 403 && body?.code === EMAIL_NOT_VERIFIED;
      // Turnstile condicional: la pantalla muestra el widget y reintenta con el token.
      if (body?.code === CAPTCHA_REQUIRED) return { error: { message: CAPTCHA_REQUIRED } };
      if (body?.message === LOGIN_BLOCKED_MESSAGE) return { error: { message: LOGIN_BLOCKED_MESSAGE } };
      return { error: { message: notVerified ? EMAIL_NOT_VERIFIED : "Credenciales inválidas" } };
    },
    async signOut() {
      clearAnalystChats();
      await post("/sign-out", {});
    },
  };
  return createFakeClient(transport);
}
