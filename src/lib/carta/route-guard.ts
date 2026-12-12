import { NextResponse, type NextRequest } from "next/server";
import { getClientIp, rateLimit } from "@/utils/rate-limit";
import { isAuthorizationError, requireRole } from "@/lib/auth/requireRole";
import { actorFromSession, type Actor } from "@/lib/data";

export type GuardResult =
  | { denied: NextResponse; actor: null; user: null }
  | { denied: null; actor: Actor; user: { id: string; email: string | null } };

/** Mismo control que /api/admin/carta: límite por IP y rol admin. El permiso de pestaña lo aplica el prefijo en permissions.ts. */
export async function guardCarta(req: NextRequest, limit: number): Promise<GuardResult> {
  if (!(await rateLimit(getClientIp(req), limit, 60_000))) {
    return { denied: NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 }), actor: null, user: null };
  }
  const auth = await requireRole("admin", req);
  if (isAuthorizationError(auth)) return { denied: auth.error, actor: null, user: null };
  return {
    denied: null,
    actor: actorFromSession({ userId: auth.user.id, role: auth.role }),
    user: { id: auth.user.id, email: auth.user.email ?? null },
  };
}
