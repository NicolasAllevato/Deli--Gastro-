import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/utils/db/admin";
import { rateLimit, getClientIp } from "@/utils/rate-limit";
import { requireRole, isAuthorizationError } from "@/lib/auth/requireRole";
import { actorFromSession, dataFor, demoOrD1, usesD1 } from "@/lib/data";
import { publishBusinessChange } from "@/lib/gambeta/publish-server";
import { readPaymentMethodsSettingStrict } from "@/lib/payments/available-methods";
import { PAYMENT_METHODS_KEY, type PaymentMethodsSetting } from "@/lib/payments/methods";
import { paymentMethodsBodySchema } from "@/lib/payments/methods-schema";

// Cuelga de /api/admin/mercadopago, que es solo del dueño (OWNER_ONLY_PREFIXES): gerente y cajero reciben 403.
// El ajuste no está en el esquema de /api/config a propósito, así ese PATCH nunca puede tocarlo.
async function guard(req: NextRequest, limit: number) {
  if (!(await rateLimit(getClientIp(req), limit, 60_000))) {
    return { error: NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 }) };
  }
  return requireRole("admin", req);
}

export async function GET(req: NextRequest) {
  const auth = await guard(req, 60);
  if (isAuthorizationError(auth)) return auth.error;
  try {
    return NextResponse.json(await readPaymentMethodsSettingStrict(createAdminClient()));
  } catch (err) {
    console.error("[medios-pago] lectura", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "No se pudo leer el ajuste." }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  const auth = await guard(req, 20);
  if (isAuthorizationError(auth)) return auth.error;

  const parsed = paymentMethodsBodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Body inválido." }, { status: 400 });

  const actor = actorFromSession({ userId: auth.user.id, role: auth.role });
  // La combinación se hace acá, sobre lo guardado: dos pestañas no se pisan el interruptor que no tocaron.
  let merged: Record<keyof PaymentMethodsSetting, boolean>;
  try {
    merged = { ...(await readPaymentMethodsSettingStrict(createAdminClient())), ...parsed.data };
  } catch (err) {
    console.error("[medios-pago] lectura", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "No se pudo leer el ajuste." }, { status: 500 });
  }
  try {
    await demoOrD1(
      async () => {
        const { error } = await createAdminClient().from("global_config").upsert([{ key: PAYMENT_METHODS_KEY, value: merged }], { onConflict: "key" });
        if (error) throw new Error(error.message);
      },
      async () => (await dataFor(actor)).catalog.setConfig(PAYMENT_METHODS_KEY, merged),
    );
  } catch (err) {
    console.error("[medios-pago] escritura", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "No se pudo guardar." }, { status: 500 });
  }
  publishBusinessChange();

  if (usesD1()) {
    // Mejor esfuerzo: la auditoría nunca rompe el guardado.
    try {
      await (await dataFor(actor)).audit.record({
        actorId: auth.user.id,
        actorEmail: auth.user.email ?? null,
        action: "medios_pago.update",
        detail: merged,
      });
    } catch (err) {
      console.error("[medios-pago] auditoría", err instanceof Error ? err.message : String(err));
    }
  }
  return NextResponse.json(merged);
}
