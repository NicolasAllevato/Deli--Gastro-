import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { guardAdminUser } from "@/lib/auth/adminGuard";
import { levelAtLeast, staffAccessOf } from "@/lib/auth/permissions";
import { actorFromSession, dataFor, usesD1 } from "@/lib/data";

const idSchema = z.string().trim().min(1).max(80);
const bodySchema = z.object({ clientId: idSchema, auditId: idSchema }).strict();

const UNAVAILABLE = { error: "Deshacer la vinculación solo está disponible con la base D1." };

const REVERT_FAILURES: Record<string, { status: number; error: string }> = {
  none: { status: 404, error: "Esta cuenta no tiene una vinculación registrada para deshacer." },
  not_found: { status: 404, error: "No encontramos esa vinculación." },
  already_reverted: { status: 409, error: "Esa vinculación ya se había deshecho." },
  superseded: { status: 409, error: "La cuenta tiene una vinculación más nueva: hay que deshacer primero esa." },
  no_detail: { status: 409, error: "La vinculación es de las primeras y no guardó a qué ficha volvía cada cosa. Hay que resolverla a mano." },
  conflict: { status: 409, error: "El saldo de la cuenta cambió mientras se preparaba. Probá de nuevo." },
};

const failure = (kind: string) => {
  const f = REVERT_FAILURES[kind] ?? REVERT_FAILURES.conflict;
  return NextResponse.json({ error: f.error, code: kind }, { status: f.status });
};

/** Qué volvería al deshacer la vinculación de WhatsApp de una cuenta (para la confirmación). No cambia nada. */
export async function GET(req: NextRequest) {
  const guard = await guardAdminUser(req, 60);
  if ("error" in guard) return guard.error;
  if (!usesD1()) return NextResponse.json(UNAVAILABLE, { status: 501 });
  const clientId = idSchema.safeParse(req.nextUrl.searchParams.get("clientId"));
  if (!clientId.success) return NextResponse.json({ error: "Pedido inválido." }, { status: 400 });
  try {
    const data = await dataFor(actorFromSession({ userId: guard.user.id, role: "admin" }));
    const preview = await data.clientLinkAdmin.preview(clientId.data);
    if (preview.kind !== "ready") return failure(preview.kind);
    return NextResponse.json(preview, { headers: { "Cache-Control": "no-store" } });
  } catch (e: unknown) {
    console.error("[admin/clients/vinculo]", e instanceof Error ? e.message : String(e));
    return NextResponse.json({ error: "No se pudo leer la vinculación." }, { status: 500 });
  }
}

/** Deshace la vinculación: puntos, saldo y pedidos vuelven a la ficha de origen. Hace falta poder editar Clientes. */
export async function POST(req: NextRequest) {
  const guard = await guardAdminUser(req, 10);
  if ("error" in guard) return guard.error;
  const access = staffAccessOf(guard.user.app_metadata);
  if (!levelAtLeast(access.permissions["comunicacion.clientes"], "edit")) {
    return NextResponse.json({ error: "No tenés permiso para editar clientes." }, { status: 403 });
  }
  if (!usesD1()) return NextResponse.json(UNAVAILABLE, { status: 501 });
  const body = bodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: "Pedido inválido." }, { status: 400 });
  try {
    const data = await dataFor(actorFromSession({ userId: guard.user.id, role: "admin" }));
    // La auditoría tiene que ser la vinculación vigente de ESA cuenta: no se acepta un id de otra.
    const preview = await data.clientLinkAdmin.preview(body.data.clientId);
    if (preview.kind !== "ready") return failure(preview.kind);
    if (preview.auditId !== body.data.auditId) return failure("not_found");
    const result = await data.clientLinkAdmin.revert(body.data.auditId);
    if (result.kind !== "reverted") return failure(result.kind);
    return NextResponse.json({ ok: true, ...result });
  } catch (e: unknown) {
    console.error("[admin/clients/vinculo]", e instanceof Error ? e.message : String(e));
    return NextResponse.json({ error: "No se pudo deshacer la vinculación." }, { status: 500 });
  }
}
