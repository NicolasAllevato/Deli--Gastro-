import { NextRequest, NextResponse } from "next/server";
import { guardAdmin } from "@/lib/auth/adminGuard";
import { requireRole, isAuthorizationError } from "@/lib/auth/requireRole";
import { actorFromSession, unlockCourierLogin, usesD1 } from "@/lib/data";

// «Destrabar ingreso por PIN»: borra los bloqueos de login de repartidores (ip, dispositivo y global).
// /api/admin/couriers exige permiso de edición en Pedidos › Repartidores (guardAdmin → requireRole).

export async function POST(req: NextRequest) {
  const denied = await guardAdmin(req, 10);
  if (denied) return denied;
  if (!usesD1()) return NextResponse.json({ ok: true, cleared: 0 });

  const auth = await requireRole("admin", req);
  if (isAuthorizationError(auth)) return auth.error;
  try {
    const { user } = auth;
    const cleared = await unlockCourierLogin(actorFromSession({ userId: user.id, role: "admin" }), { id: user.id, email: user.email ?? null });
    return NextResponse.json({ ok: true, cleared });
  } catch (error: unknown) {
    console.error("[admin/couriers] destrabar ingreso", error);
    return NextResponse.json({ error: "No se pudo destrabar el ingreso." }, { status: 500 });
  }
}
