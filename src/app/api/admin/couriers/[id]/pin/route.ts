import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/utils/db/admin";
import { guardCourierPinReveal } from "@/lib/auth/adminGuard";
import { actorFromSession, dataFor, usesD1 } from "@/lib/data";
import { revealCourierPin } from "@/lib/courier-pins";

// Muestra el PIN actual de un repartidor, a pedido (botón "Mostrar clave"), sin caché. Pide el permiso «Ver el PIN de
// los repartidores» y poder editar Repartidores; cada vista queda en el registro de auditoría (sin el PIN ni el nombre).

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await guardCourierPinReveal(req, 30);
  if ("error" in guard) return guard.error;

  const { id } = await params;
  if (!z.uuid().safeParse(id).success) {
    return NextResponse.json({ error: "Repartidor inválido." }, { status: 400, headers: NO_STORE });
  }
  try {
    const result = await revealCourierPin(createAdminClient(), id);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status, headers: NO_STORE });
    await auditReveal(guard.user, id);
    return NextResponse.json({ pin: result.pin }, { headers: NO_STORE });
  } catch (error: unknown) {
    console.error("[admin/couriers] ver PIN", error);
    return NextResponse.json({ error: "No se pudo leer el PIN." }, { status: 500, headers: NO_STORE });
  }
}

/** Mejor esfuerzo: un fallo del registro se loguea y no impide mostrar el PIN. */
async function auditReveal(user: { id: string; email?: string | null }, courierId: string): Promise<void> {
  if (!usesD1()) return;
  try {
    const data = await dataFor(actorFromSession({ userId: user.id, role: "admin" }));
    await data.audit.record({ actorId: user.id, actorEmail: user.email ?? null, action: "courier.pin_reveal", detail: { courierId } });
  } catch (e) {
    console.error("[admin/couriers] auditoría del PIN", e instanceof Error ? e.message : String(e));
  }
}
