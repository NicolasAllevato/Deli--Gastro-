import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/utils/db/admin";
import { rateLimit, getClientIp } from "@/utils/rate-limit";
import { requireClient } from "@/lib/auth/requireClient";
import { isAuthorizationError } from "@/lib/auth/requireRole";
import { clientAddressesApp, dataFor, usesD1 } from "@/lib/data";
import { profilePatchSchema } from "@/lib/client-addresses-schema";

/**
 * Perfil del cliente autenticado: solo sus propios datos (client.id).
 */
export async function GET(req: NextRequest) {
  if (!(await rateLimit(getClientIp(req), 60, 60_000))) {
    return NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 });
  }
  const auth = await requireClient(req);
  if (isAuthorizationError(auth)) return auth.error;

  if (usesD1()) {
    // La capa resuelve la ficha desde el user_id de la sesión.
    const profile = await (await dataFor({ kind: "cliente", userId: auth.user.id })).clients.ownProfile();
    if (!profile) return NextResponse.json({ error: "Tuvimos un problema de nuestro lado. Probá de nuevo en unos minutos." }, { status: 500 });
    return NextResponse.json({ email: auth.user.email ?? null, ...profile });
  }

  const db = createAdminClient();
  const [{ data: client, error }, { count }] = await Promise.all([
    db.from("clients").select("id, name, phone, address, total_points, created_at, preferred_payment").eq("id", auth.client.id).single(),
    db.from("orders").select("id", { count: "exact", head: true }).eq("client_id", auth.client.id),
  ]);
  if (error || !client) {
    console.error("[client] perfil", error?.message);
    return NextResponse.json({ error: "Tuvimos un problema de nuestro lado. Probá de nuevo en unos minutos." }, { status: 500 });
  }
  return NextResponse.json({ email: auth.user.email ?? null, client, ordersTotal: count ?? 0 });
}

/** Preferencias del propio cliente. Hoy solo la forma de pago que el carrito trae elegida (sin datos de tarjetas). */
export async function PATCH(req: NextRequest) {
  if (!(await rateLimit(getClientIp(req), 30, 60_000))) {
    return NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 });
  }
  const auth = await requireClient(req);
  if (isAuthorizationError(auth)) return auth.error;

  const parsed = profilePatchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Forma de pago inválida." }, { status: 400 });

  try {
    const saved = await (await clientAddressesApp(auth.user.id)).setPreferredPayment(parsed.data.preferredPayment);
    return saved ? NextResponse.json({ preferredPayment: parsed.data.preferredPayment }) : NextResponse.json({ error: "Tuvimos un problema de nuestro lado. Probá de nuevo en unos minutos." }, { status: 500 });
  } catch (err) {
    console.error("[client] preferencia de pago", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Tuvimos un problema de nuestro lado. Probá de nuevo en unos minutos." }, { status: 500 });
  }
}
