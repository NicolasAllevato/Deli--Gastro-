import "server-only";
import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import { DEMO_COOKIE, isDemoMode } from "@/lib/demo/mode";
import type { CourierAuth } from "@/lib/courier-pins";
import { courierSessionCookies, createCourierUser, renameCourierUser, setCourierBlocked } from "@/lib/data";
import { parseSetCookieHeader } from "better-auth/cookies";

/** Alta y bloqueo de repartidores (en demo no hay usuarios reales: ids al azar). */
export function courierAuth(): CourierAuth {
  if (isDemoMode()) {
    return {
      async createUser() { return { id: randomUUID() }; },
      async setBlocked() { return null; },
      async rename() { return null; },
    };
  }

  return d1CourierAuth();
}

/** Usuarios en la tabla "user" de D1, sin cuenta de contraseña. */
function d1CourierAuth(): CourierAuth {
  return {
    async createUser(name) {
      try {
        return { id: await createCourierUser(name) };
      } catch (e) {
        console.error("[couriers] alta en D1", e instanceof Error ? e.message : "error");
        return { error: "No se pudo crear el usuario del repartidor." };
      }
    },
    async setBlocked(userId, blocked) {
      const ok = await setCourierBlocked(userId, blocked).catch(() => false);
      return ok ? null : "No se pudo actualizar el acceso del repartidor.";
    },
    async rename(userId, name) {
      const ok = await renameCourierUser(userId, name).catch(() => false);
      return ok ? null : "No se pudo actualizar el nombre del repartidor.";
    },
  };
}

/** Copia a este response las cookies que firmó Better Auth. */
async function applyD1CourierSession(userId: string): Promise<string | null> {
  const setCookies = await courierSessionCookies(userId);
  if (!setCookies) return "No se pudo iniciar la sesión.";
  const jar = await cookies();
  for (const [name, attrs] of parseSetCookieHeader(setCookies.join(", "))) {
    jar.set(name, attrs.value, {
      httpOnly: attrs.httponly ?? true,
      secure: attrs.secure ?? true,
      sameSite: "lax",
      path: attrs.path ?? "/",
      ...(attrs["max-age"] !== undefined ? { maxAge: Number(attrs["max-age"]) } : {}),
    });
  }
  return null;
}

/**
 * Abre la sesión del repartidor en este navegador (cookie de Better Auth), sin contraseña:
 * el servidor ya validó el PIN.
 */
export async function startCourierSession(userId: string): Promise<string | null> {
  if (isDemoMode()) {
    // La demo tiene una sola cuenta de repartidor: cualquier PIN válido entra como ella.
    (await cookies()).set(DEMO_COOKIE, "repartidor", { httpOnly: true, sameSite: "lax", path: "/", maxAge: 60 * 60 * 8 });
    return null;
  }

  return applyD1CourierSession(userId);
}
