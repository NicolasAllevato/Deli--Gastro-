import type { User } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { rateLimit, getClientIp } from "@/utils/rate-limit";
import { requireRole, isAuthorizationError } from "@/lib/auth/requireRole";
import { canManageUsers, staffAccessOf, type StaffAccess } from "@/lib/auth/permissions";
import { courierPinDenial } from "@/lib/auth/staff-guard";
import { isSuperOwnerEmail, superOwnerEmailFrom } from "@/lib/auth/owner-rules";

/**
 * Límite de pedidos por IP + exige rol admin. Devuelve la respuesta de error
 * (429/401/403) o null si la solicitud puede seguir.
 *
 * Además de rol y CSRF, `requireRole` aplica los permisos por sección del personal (gerente, cajero)
 * según la URL y el método del pedido, así que las rutas no repiten esa verificación.
 */
export async function guardAdmin(req: NextRequest, limitPerMinute: number): Promise<NextResponse | null> {
  const guard = await guardAdminUser(req, limitPerMinute);
  return "error" in guard ? guard.error : null;
}

export type AdminUserGuardResult = { error: NextResponse } | { user: User };

/** Como `guardAdmin`, pero devuelve además el usuario para las rutas que deciden o auditan según quién llama. */
export async function guardAdminUser(req: NextRequest, limitPerMinute: number): Promise<AdminUserGuardResult> {
  if (!(await rateLimit(getClientIp(req), limitPerMinute, 60_000))) {
    return { error: NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 }) };
  }
  const auth = await requireRole("admin", req);
  return isAuthorizationError(auth) ? { error: auth.error } : { user: auth.user };
}

/** `guardAdminUser` + el permiso de ver el PIN de los repartidores (con poder editar Repartidores). */
export async function guardCourierPinReveal(req: NextRequest, limitPerMinute: number): Promise<AdminUserGuardResult> {
  const guard = await guardAdminUser(req, limitPerMinute);
  if ("error" in guard) return guard;
  const denied = courierPinDenial(guard.user.app_metadata);
  return denied ? { error: NextResponse.json({ error: denied }, { status: 403 }) } : guard;
}

export type OwnerGuardResult = { error: NextResponse } | { user: User; access: StaffAccess };

/**
 * Como `guardAdmin` pero solo para el dueño (staff_role = admin): gestión de usuarios.
 * Devuelve el usuario y su acceso para que la ruta sepa quién edita.
 */
export async function guardOwner(req: NextRequest, limitPerMinute: number): Promise<OwnerGuardResult> {
  if (!(await rateLimit(getClientIp(req), limitPerMinute, 60_000))) {
    return { error: NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 }) };
  }
  const auth = await requireRole("admin", req);
  if (isAuthorizationError(auth)) return { error: auth.error };
  const access = staffAccessOf(auth.user.app_metadata);
  if (!canManageUsers(access)) {
    return { error: NextResponse.json({ error: "Solo el dueño puede gestionar usuarios." }, { status: 403 }) };
  }
  return { user: auth.user, access };
}

export type SuperOwnerGuardResult = { error: NextResponse } | { user: User; access: StaffAccess };

/**
 * Solo el dueño principal (el email de SUPER_OWNER_EMAIL): eliminación de usuarios de la app. Un dueño común, un gerente
 * o un cajero reciben 403. Sin SUPER_OWNER_EMAIL configurada nadie pasa (modo seguro). La capa de datos lo vuelve a
 * verificar contra la base: acá se corta temprano, antes de leer el cuerpo.
 */
export async function guardSuperOwner(req: NextRequest, limitPerMinute: number): Promise<SuperOwnerGuardResult> {
  const guard = await guardOwner(req, limitPerMinute);
  if ("error" in guard) return guard;
  if (!isSuperOwnerEmail(guard.user.email, superOwnerEmailFrom(process.env))) {
    return { error: NextResponse.json({ error: "Solo el dueño principal puede eliminar usuarios." }, { status: 403 }) };
  }
  return guard;
}
