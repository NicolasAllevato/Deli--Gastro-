import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/utils/db/admin";
import { guardAdminUser } from "@/lib/auth/adminGuard";
import { generatedPinDenial } from "@/lib/auth/staff-guard";
import { courierAuth } from "@/lib/courier-auth";
import { changeCourierPin, courierNameSchema, pinSchema, renameCourier, setCourierActive } from "@/lib/courier-pins";

// Cambiar el PIN (elegido o generado), editar el nombre o activar/desactivar a un repartidor.

const patchSchema = z.union([
  z.object({ action: z.literal("pin"), pin: pinSchema.optional() }),
  z.object({ action: z.literal("active"), active: z.boolean() }),
  z.object({ action: z.literal("name"), name: courierNameSchema }),
]);

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await guardAdminUser(req, 20);
  if ("error" in guard) return guard.error;

  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return NextResponse.json({ error: "Repartidor inválido." }, { status: 400 });

  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Datos inválidos." }, { status: 400 });
  }
  const body = parsed.data;
  if (body.action === "pin") {
    const forbidden = generatedPinDenial(guard.user.app_metadata, body.pin);
    if (forbidden) return NextResponse.json({ error: forbidden }, { status: 403 });
  }
  try {
    const db = createAdminClient();
    if (body.action === "pin") {
      const result = await changeCourierPin(db, id, body.pin);
      if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
      return NextResponse.json({ courier: result.courier, pin: result.pin });
    }
    if (body.action === "name") {
      const renamed = await renameCourier(db, courierAuth(), id, body.name);
      if (!renamed.ok) return NextResponse.json({ error: renamed.error }, { status: renamed.status });
      return NextResponse.json({ courier: renamed.courier });
    }
    const result = await setCourierActive(db, courierAuth(), id, body.active);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json({ courier: result.courier });
  } catch (error: unknown) {
    console.error("[admin/couriers] actualizar", error);
    return NextResponse.json({ error: "No se pudo actualizar el repartidor." }, { status: 500 });
  }
}
