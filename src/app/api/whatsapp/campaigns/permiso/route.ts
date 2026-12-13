import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/utils/db/admin";
import { rateLimit, getClientIp } from "@/utils/rate-limit";
import { requireRole, isAuthorizationError } from "@/lib/auth/requireRole";
import { staffAccessDenial } from "@/lib/auth/staff-guard";
import { searchConsentClients, setConsent } from "@/lib/whatsapp/invite-consent";

const patchSchema = z.object({ clientId: z.string().uuid(), optIn: z.boolean() }).strict();

const REASONS = {
  no_existe: { status: 404, error: "No encontramos a ese cliente." },
  baja: { status: 409, error: "Pidió no recibir más mensajes (BAJA) o dio de baja su cuenta: no se puede reactivar desde acá. Solo vuelve si él escribe ALTA por WhatsApp." },
  anonimo: { status: 409, error: "Es un cliente sin datos de contacto: no se le puede marcar el permiso." },
  error: { status: 500, error: "No se pudo guardar el permiso." },
} as const;

/** Busca clientes por nombre o teléfono (mínimo 3 caracteres) para marcarles el permiso de novedades por WhatsApp. Muestra datos de contacto: pide poder editar Campañas. */
export async function GET(req: NextRequest) {
  if (!(await rateLimit(getClientIp(req), 60, 60_000))) return NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 });
  const auth = await requireRole("admin", req);
  if (isAuthorizationError(auth)) return auth.error;
  const denied = staffAccessDenial(auth.user.app_metadata, { url: req.url, method: "PATCH" });
  if (denied) return NextResponse.json({ error: denied }, { status: 403 });

  try {
    return NextResponse.json(await searchConsentClients(createAdminClient(), req.nextUrl.searchParams.get("q") ?? ""));
  } catch {
    return NextResponse.json({ error: "No se pudo buscar a los clientes." }, { status: 500 });
  }
}

/** Marca o saca «Acepta recibir novedades por WhatsApp». Guarda quién lo hizo (id del usuario). No reactiva a quien pidió BAJA. */
export async function PATCH(req: NextRequest) {
  if (!(await rateLimit(getClientIp(req), 30, 60_000))) return NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 });
  const auth = await requireRole("admin", req);
  if (isAuthorizationError(auth)) return auth.error;

  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Pedido inválido." }, { status: 400 });

  const result = await setConsent(createAdminClient(), parsed.data.clientId, parsed.data.optIn, auth.user.id);
  if (!result.ok) return NextResponse.json({ error: REASONS[result.reason].error }, { status: REASONS[result.reason].status });
  return NextResponse.json({ ok: true, optedIn: result.optedIn });
}
