import type { SupabaseClient, User } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { createFakeClient, type DemoTransport } from "@/lib/demo/fake-client";
import { rejectTableAccess } from "@/lib/session-no-tables";

/** Mensaje que devuelve `signIn` cuando falta confirmar el mail de la cuenta. */
export const EMAIL_NOT_VERIFIED = "EMAIL_NOT_VERIFIED";

/**
 * Cliente del navegador (etapa 3): solo sesión, contra Better Auth en
 * /api/auth. Los datos se piden a las rutas /api de la app: no accede a tablas (sin RLS en D1). Lo que devuelve getUser es para mostrar: la autorización la
 * decide siempre el servidor.
 */
export function createD1BrowserClient(): SupabaseClient<Database> {
  const post = (path: string, body: unknown) =>
    fetch(`/api/auth${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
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
    async signIn(email, password) {
      const res = await post("/sign-in/email", { email, password });
      if (res.ok) return { error: null };
      // 403 = cuenta sin confirmar (Better Auth EMAIL_NOT_VERIFIED); la pantalla de ingreso ofrece reenviar el mail.
      return { error: { message: res.status === 403 ? EMAIL_NOT_VERIFIED : "Credenciales inválidas" } };
    },
    async signOut() {
      await post("/sign-out", {});
    },
  };
  return createFakeClient(transport);
}
