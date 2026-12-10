import { NextRequest, NextResponse } from "next/server";
import { guardOwner } from "@/lib/auth/adminGuard";
import { isDemoMode } from "@/lib/demo/mode";
import { actorFromSession, usesD1, staffUsersApp } from "@/lib/data";
import { resendWelcomeApi } from "@/lib/staff-users/api";

// Reenvía el mail de bienvenida (link para crear la contraseña). Solo el dueño, con tope bajo de uso.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await guardOwner(req, 5);
  if ("error" in guard) return guard.error;
  if (!usesD1() || isDemoMode()) {
    return NextResponse.json({ error: "La gestión de usuarios solo está disponible con la base D1." }, { status: 501 });
  }
  const { id } = await params;
  const actor = actorFromSession({ userId: guard.user.id, role: "admin" });
  const r = await resendWelcomeApi(staffUsersApp, guard.access, actor, id);
  return NextResponse.json(r.body, { status: r.status });
}
