import { createAdminClient } from "@/utils/db/admin";
import { resolveEmailSender } from "@/lib/daily-summary/email";
import { getEmailBinding } from "@/lib/daily-summary/email-binding";
import { loadBrand } from "./brand-server.ts";
import { sendDeliverySummary, type DeliveryEmailData, type DeliveryEmailDeps } from "./delivery-email.ts";

async function load(orderId: string): Promise<DeliveryEmailData | null> {
  const db = createAdminClient();
  const { data: order } = await db
    .from("orders")
    .select("id, client_id, total, delivery_fee, payment_method, credit_applied, fulfillment, delivery_address, notes")
    .eq("id", orderId)
    .maybeSingle();
  if (!order?.client_id) return null;
  const [{ data: client }, { data: items }] = await Promise.all([
    db.from("clients").select("name, email").eq("id", order.client_id).maybeSingle(),
    db.from("order_items").select("name, qty, unit_price").eq("order_id", orderId),
  ]);
  return {
    email: client?.email ?? null,
    summary: {
      customerName: client?.name ?? null,
      items: (items ?? []).map((i) => ({ name: i.name, qty: Number(i.qty), unitPrice: Number(i.unit_price) })),
      deliveryFee: Number(order.delivery_fee ?? 0),
      total: Number(order.total),
      paymentMethod: order.payment_method,
      creditApplied: Number(order.credit_applied ?? 0),
      redeemed: /Canje de puntos:/.test(order.notes ?? ""),
      pickup: order.fulfillment === "pickup",
      deliveryAddress: order.delivery_address,
    },
  };
}

/** UPDATE condicional: solo uno de dos disparos simultáneos (o repetidos) obtiene la fila. */
async function claim(orderId: string): Promise<boolean> {
  const { data, error } = await createAdminClient()
    .from("orders")
    .update({ delivery_email_sent_at: new Date().toISOString() })
    .eq("id", orderId)
    .is("delivery_email_sent_at", null)
    .select("id")
    .maybeSingle();
  if (error) throw new Error(error.message);
  return Boolean(data);
}

async function release(orderId: string): Promise<void> {
  const { error } = await createAdminClient().from("orders").update({ delivery_email_sent_at: null }).eq("id", orderId);
  if (error) throw new Error(error.message);
}

const deps: DeliveryEmailDeps = {
  load,
  claim,
  release,
  brand: loadBrand,
  async send(message) {
    const sender = resolveEmailSender(undefined, { binding: await getEmailBinding() });
    if (!sender) throw new Error("no hay proveedor de correo configurado");
    await sender.send(message);
  },
};

/** Para `after()` en la ruta de pedidos: no bloquea la respuesta y no lanza. */
export function sendDeliverySummaryEmail(orderId: string): Promise<unknown> {
  return sendDeliverySummary(deps, orderId);
}
