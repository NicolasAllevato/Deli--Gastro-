import { NextRequest, NextResponse, after } from "next/server";
import { createAdminClient } from "@/utils/db/admin";
import { rateLimit, getClientIp } from "@/utils/rate-limit";
import { requireClient } from "@/lib/auth/requireClient";
import { isAuthorizationError } from "@/lib/auth/requireRole";
import { createDeliveryOrder, SCHEDULED_UNAVAILABLE } from "@/lib/orders-create";
import { notifyOrderEvent } from "@/lib/whatsapp/notify";
import { getGateway } from "@/lib/payments/gateway";
import { startOnlinePayment } from "@/lib/payments/intents";
import { checkoutMethodRejection } from "@/lib/payments/available-methods";
import { clientOrders } from "@/lib/client-reads";
import { loadAgentSettings } from "@/lib/agent/settings";
import { createOrderSchema } from "@/lib/client-order-body";
import { resolveOrderAddress } from "@/lib/client-order-address";
import { clientAddressesApp, pickClientOrder } from "@/lib/data";
import { ADDRESS_UNVERIFIED, resolvePlace } from "@/lib/place-proof";
import { checkClientSchedule, describeScheduled } from "@/lib/scheduling";
import { closedHoursRejection } from "@/lib/client-order-gate";

/** Con `code` (y `total` si el precio cambió) el portal sabe qué hacer sin leer el texto. */
const failureBody = (f: { message: string; code?: string; total?: number }) => ({
  error: f.message,
  ...(f.code === "total_changed" || f.code === "promo_unavailable" ? { code: f.code } : {}),
  ...(f.code === "total_changed" && f.total !== undefined ? { total: f.total } : {}),
});

/** Pedidos del cliente autenticado (más recientes primero). */
export async function GET(req: NextRequest) {
  if (!(await rateLimit(getClientIp(req), 200, 60_000))) {
    return NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 });
  }

  const auth = await requireClient(req);
  if (isAuthorizationError(auth)) return auth.error;

  try {
    const data = await clientOrders({ db: createAdminClient(), userId: auth.user.id, clientId: auth.client.id });
    return NextResponse.json(data);
  } catch (err) {
    console.error("[client] pedidos", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "Tuvimos un problema de nuestro lado. Probá de nuevo en unos minutos." }, { status: 500 });
  }
}

/**
 * Checkout. El cliente sólo manda ids y cantidades: precios, subtotal y
 * costo de envío se recalculan en el servidor (ver `createDeliveryOrder`).
 */
export async function POST(req: NextRequest) {
  if (!(await rateLimit(getClientIp(req), 10, 60_000))) {
    return NextResponse.json({ error: "Demasiadas solicitudes." }, { status: 429 });
  }

  const auth = await requireClient(req);
  if (isAuthorizationError(auth)) return auth.error;

  const parsed = createOrderSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Body inválido." }, { status: 400 });
  }
  const { items, addressId, saveAddress, addressLabel, paymentMethod, rewardId, scheduledFor: scheduledInput, expectedTotal } = parsed.data;
  const addresses = await clientAddressesApp(auth.user.id);

  const resolved = await resolveOrderAddress((id) => addresses.get(id), parsed.data);
  if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: resolved.status });
  const { point: address, form: addressForm, notes } = resolved.value;
  // Una dirección guardada trae su confianza de la base; una nueva solo vale si su punto salió de /api/geocode para esa calle,
  // altura y localidad, y su confianza sale de esa firma.
  let confidence = resolved.value.confidence;
  if (!addressId) {
    const place = resolvePlace(addressForm, address, parsed.data.proof, { verified: parsed.data.verified, mapLabel: parsed.data.mapLabel });
    if (!place.ok) return NextResponse.json(ADDRESS_UNVERIFIED, { status: 400 });
    confidence = place.confidence;
  }
  const rememberAddress = () => {
    after(async () => {
      try {
        if (addressId) return await addresses.markUsed(addressId);
        if (!addressForm || !saveAddress) return;
        const saved = await addresses.create({ label: addressLabel, form: addressForm, lat: address.lat, lng: address.lng, ...(confidence ? { confidence } : {}) });
        if (saved.ok) await addresses.markUsed(saved.address.id);
      } catch (err) {
        console.error("[client] recordar dirección", err instanceof Error ? err.message : err);
      }
    });
  };

  const db = createAdminClient();

  // Con el saldo a favor cubriendo todo no se cobra nada, pero igual hace falta un medio habilitado: no es un atajo al interruptor.
  const rejectedMethod = await checkoutMethodRejection(db, paymentMethod);
  if (rejectedMethod) return NextResponse.json({ error: rejectedMethod, code: "payment_not_supported" }, { status: 400 });

  // Lo antes posible con el local cerrado por horario: se recomienda programarlo. Cubre también la apertura del pago online.
  if (!scheduledInput) {
    const closed = await closedHoursRejection(db);
    if (closed) return NextResponse.json(closed, { status: 409 });
  }

  // Pedido programado: mismas reglas que el bot (anticipación, máximo de días y horario del local).
  let schedule: { scheduledFor: string; text: string } | null = null;
  if (scheduledInput) {
    const settings = await loadAgentSettings(db);
    const checked = checkClientSchedule(scheduledInput, paymentMethod, new Date(), settings.hours, settings.schedule);
    if (!checked.ok) return NextResponse.json({ error: checked.message, code: "schedule_invalid" }, { status: 400 });
    schedule = { scheduledFor: checked.scheduledFor, text: describeScheduled(checked.scheduledFor) };
  }
  const scheduledExtra = schedule ? { scheduled_text: schedule.text } : {};

  const order = {
    clientId: auth.client.id,
    items,
    address,
    ...(confidence ? { addressConfidence: confidence } : {}),
    paymentMethod,
    notes,
    rewardId,
    ...(expectedTotal !== undefined ? { expectedTotal } : {}),
    ...(schedule ? { scheduledFor: schedule.scheduledFor } : {}),
    channel: "web" as const,
    actor: "cliente",
  };

  // Con Mercado Pago el pedido todavía no existe: se abre el pago y el pedido se crea cuando se aprueba.
  if (paymentMethod === "Mercado Pago") {
    const gateway = await getGateway();
    if (!gateway) {
      return NextResponse.json({ error: "El pago con Mercado Pago todavía no está habilitado." }, { status: 400 });
    }
    const started = await startOnlinePayment(db, gateway, order);
    if (!started.ok) return NextResponse.json(failureBody(started), { status: started.status });
    // El saldo a favor pagó todo: no hay link de pago, el pedido ya existe.
    rememberAddress();
    if (started.value.order) {
      const paid = started.value.order;
      after(() => notifyOrderEvent(db, paid.id, "created"));
      return NextResponse.json({ ...pickClientOrder(paid), ...scheduledExtra }, { status: 201 });
    }
    return NextResponse.json(
      { paymentUrl: started.value.url, intentId: started.value.intentId, total: started.value.total, ...scheduledExtra },
      { status: 201 },
    );
  }

  const result = await createDeliveryOrder(db, order);
  if (!result.ok && schedule && result.code === SCHEDULED_UNAVAILABLE) {
    return NextResponse.json({ error: "Los pedidos programados todavía no están disponibles. Pedí para ahora o probá más tarde." }, { status: 503 });
  }
  if (!result.ok) return NextResponse.json(failureBody(result), { status: result.status });

  rememberAddress();
  after(() => notifyOrderEvent(db, result.value.id, "created"));
  return NextResponse.json({ ...pickClientOrder(result.value), ...scheduledExtra }, { status: 201 });
}
