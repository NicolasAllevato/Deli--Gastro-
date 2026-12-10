import { NextRequest, NextResponse } from "next/server";
import { guardOwner } from "@/lib/auth/adminGuard";
import { isDemoMode } from "@/lib/demo/mode";
import { actorFromSession, usesD1, staffUsersApp } from "@/lib/data";
import { resendWelcomeApi } from "@/lib/staff-users/api";
import { rateLimit } from "@/utils/rate-limit";

const PER_USER_LIMIT = 3;
const PER_USER_WINDOW_MS = 60 * 60_000;

// Reenvía el mail de bienvenida (link para crear la contraseña). Solo el dueño; tope por IP y 3 por hora por usuario destino.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await guardOwner(req, 5);
  if ("error" in guard) return guard.error;
  if (!usesD1() || isDemoMode()) {
    return NextResponse.json({ error: "La gestión de usuarios solo está disponible con la base D1." }, { status: 501 });
  }
  const { id } = await params;
  if (!(await rateLimit(`staff-welcome:${id.slice(0, 64)}`, PER_USER_LIMIT, PER_USER_WINDOW_MS))) {
    return NextResponse.json({ error: "Ya se mandaron varias bienvenidas a este usuario. Probá de nuevo en una hora." }, { status: 429 });
  }
  const actor = actorFromSession({ userId: guard.user.id, role: "admin" });
  const r = await resendWelcomeApi(staffUsersApp, guard.access, actor, id);
  return NextResponse.json(r.body, { status: r.status });
}
