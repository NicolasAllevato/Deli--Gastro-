import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/utils/db/admin";
import { guardAdminUser } from "@/lib/auth/adminGuard";
import { actorFromSession, dataFor, demoOrD1, promoOptionsApp, usesD1 } from "@/lib/data";
import { applyPlanInMemory, loadAdminPromoOptions, PromoOptionsError, promoOptionsInputSchema, savePromoOptions } from "@/lib/promo-options-admin";

// Opciones que elige el cliente en cada promo (Promos del día). El permiso es el de la sección: ver para leer, editar para guardar
// (lo decide `requireRole` según `API_RULES`, igual que el resto de /api/admin).

function serverError(op: string, err: unknown) {
  console.error(`[admin/promos-opciones] ${op}`, err instanceof Error ? err.message : err);
  return NextResponse.json({ error: "No se pudo completar la operación. Revisá tu conexión y probá de nuevo." }, { status: 500 });
}

export async function GET(req: NextRequest) {
  const guard = await guardAdminUser(req, 60);
  if ("error" in guard) return guard.error;
  try {
    return NextResponse.json(await loadAdminPromoOptions(createAdminClient()), { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return serverError("leer", err);
  }
}

export async function PUT(req: NextRequest) {
  const guard = await guardAdminUser(req, 20);
  if ("error" in guard) return guard.error;
  const parsed = promoOptionsInputSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Datos inválidos." }, { status: 400 });
  try {
    const db = createAdminClient();
    const saved = await savePromoOptions(db, parsed.data, (ops) => demoOrD1(() => applyPlanInMemory(db, ops), () => promoOptionsApp.apply(ops)));
    if (usesD1()) {
      // Mejor esfuerzo: la auditoría nunca rompe el guardado.
      try {
        const actor = actorFromSession({ userId: guard.user.id, role: "admin" });
        await (await dataFor(actor)).audit.record({
          actorId: guard.user.id,
          actorEmail: guard.user.email ?? null,
          action: "promos_opciones.update",
          detail: { product_fudo_id: parsed.data.product_fudo_id, groups: parsed.data.groups.map((g) => ({ name: g.name, quantity: g.quantity, items: g.items.length })) },
        });
      } catch (err) {
        console.error("[admin/promos-opciones] auditoría", err instanceof Error ? err.message : String(err));
      }
    }
    return NextResponse.json({ ...saved, ...(await loadAdminPromoOptions(db)) });
  } catch (err) {
    if (err instanceof PromoOptionsError) return NextResponse.json({ error: err.message }, { status: 400 });
    return serverError("guardar", err);
  }
}
