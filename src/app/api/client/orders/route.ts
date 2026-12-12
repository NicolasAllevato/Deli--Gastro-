import { NextRequest, NextResponse, after } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/utils/db/admin";
import { rateLimit, getClientIp } from "@/utils/rate-limit";
import { requireClient } from "@/lib/auth/requireClient";
import { isAuthorizationError } from "@/lib/auth/requireRole";
import { PAYMENT_METHODS } from "@/lib/orders";
import { createDeliveryOrder } from "@/lib/orders-create";
import { notifyOrderEvent } from "@/lib/whatsapp/notify";
import { getGateway } from "@/lib/payments/gateway";
import { startOnlinePayment } from "@/lib/payments/intents";
import { checkoutMethodRejection } from "@/lib/payments/available-methods";
import { clientOrders } from "@/lib/client-reads";
import { loadAgentSettings } from "@/lib/agent/settings";
import { orderItemSchema, addressFormSchema } from "@/lib/client-order-schema";
import { deliveryDetails, formatAddressText } from "@/lib/client-address";
import { saveClientAddress } from "@/lib/client-address-server";
import { checkClientSchedule, describeScheduled, isMissingScheduledColumn } from "@/lib/scheduling";

const createSchema = z.object({
  items: z
    .array(orderItemSchema)
    .min(1, "El carrito está vacío")
    .max(30),
  address: z.object({
    address: z.string().trim().min(5, "Indicá la dirección de entrega").max(200),
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
  }),
  /** Dirección en campos: si viene, el servidor arma el texto de entrega con ella y las notas llevan entre calles y referencias. */
  addressForm: addressFormSchema.optional(),
  /** Guardarla como la dirección del cliente (con su coordenada) para los próximos pedidos. */
  saveAddress: z.boolean().optional(),
  paymentMethod: z.enum(PAYMENT_METHODS),
  notes: z.string().trim().max(300).optional(),
  rewardId: z.string().min(1).max(40).optional(),
  /** Pedido programado: «YYYY-MM-DDTHH:mm» en hora de Argentina. El servidor lo valida. Ausente = lo antes posible. */
  scheduledFor: z.string().trim().min(10).max(40).optional(),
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
    return NextResponse.json({ error: "Error interno." }, { status: 500 });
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

  const parsed = createSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Body inválido." }, { status: 400 });
  }
  const { items, address: pointInput, addressForm, saveAddress, paymentMethod, notes: notesInput, rewardId, scheduledFor: scheduledInput } = parsed.data;
  const address = addressForm ? { ...pointInput, address: formatAddressText(addressForm) } : pointInput;
  const notes = addressForm
    ? [deliveryDetails(addressForm), notesInput].filter(Boolean).join(" · ").slice(0, 300) || undefined
    : notesInput;
  const rememberAddress = () => {
    if (addressForm && saveAddress) after(() => saveClientAddress(db, auth.client.id, addressForm, address));
  };

  const db = createAdminClient();

  // Con el saldo a favor cubriendo todo no se cobra nada, pero igual hace falta un medio habilitado: no es un atajo al interruptor.
  const rejectedMethod = await checkoutMethodRejection(db, paymentMethod);
  if (rejectedMethod) return NextResponse.json({ error: rejectedMethod, code: "payment_not_supported" }, { status: 400 });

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
    paymentMethod,
    notes,
    rewardId,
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
    if (!started.ok) return NextResponse.json({ error: started.message }, { status: started.status });
    // El saldo a favor pagó todo: no hay link de pago, el pedido ya existe.
    rememberAddress();
    if (started.value.order) {
      const paid = started.value.order;
      after(() => notifyOrderEvent(db, paid.id, "created"));
      return NextResponse.json({ ...paid, ...scheduledExtra }, { status: 201 });
    }
    return NextResponse.json(
      { paymentUrl: started.value.url, intentId: started.value.intentId, total: started.value.total, ...scheduledExtra },
      { status: 201 },
    );
  }

  const result = await createDeliveryOrder(db, order);
  if (!result.ok && schedule && isMissingScheduledColumn(new Error(result.message))) {
    return NextResponse.json({ error: "Los pedidos programados todavía no están disponibles. Pedí para ahora o probá más tarde." }, { status: 503 });
  }
  if (!result.ok) return NextResponse.json({ error: result.message }, { status: result.status });

  rememberAddress();
  after(() => notifyOrderEvent(db, result.value.id, "created"));
  return NextResponse.json({ ...result.value, ...scheduledExtra }, { status: 201 });
}
