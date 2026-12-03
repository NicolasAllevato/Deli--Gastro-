export const dynamic = "force-dynamic";

import { requireClientPage } from "@/lib/auth/clientPage";
import { isDemoMode } from "@/lib/demo/mode";
import { readConfig } from "@/lib/orders-server";
import { availableCredit } from "@/lib/credit-server";
import { isOnlinePaymentEnabled } from "@/lib/payments/gateway";
import { loadAgentSettings } from "@/lib/agent/settings";
import { listScheduleSlots, mercadoPagoLeadMin } from "@/lib/scheduling";
import CheckoutClient from "./CheckoutClient";

export default async function CarritoPage() {
  const { client, db } = await requireClientPage();
  const config = await readConfig(db);
  // Saldo a favor que se puede usar ahora (sin lo reservado en pagos pendientes): el mismo que descuenta el servidor.
  const credit = client ? await availableCredit(db, client.id) : 0;

  // Categoría de cada producto: el carrito muestra el canje con la misma regla que valida el servidor.
  const [{ data: products }, { data: categories }] = await Promise.all([
    db.from("products").select("id, category_id"),
    db.from("categories").select("id, name"),
  ]);
  const nameById = new Map((categories ?? []).map((c) => [String(c.id), String(c.name)]));
  const productCategories: Record<string, string> = {};
  for (const p of products ?? []) {
    const name = p.category_id ? nameById.get(String(p.category_id)) : undefined;
    if (name) productCategories[String(p.id)] = name;
  }

  // Horarios válidos para programar el pedido (los mismos que acepta el servidor y el bot).
  const settings = await loadAgentSettings(db);
  const scheduleDays = listScheduleSlots(new Date(), settings.hours, settings.schedule);

  return (
    <CheckoutClient
      clientAddress={client?.address ?? null}
      paused={config.modo_pausa === true || config.tienda_activa === false}
      showSamples={isDemoMode()}
      points={client?.total_points ?? 0}
      credit={credit}
      productCategories={productCategories}
      onlinePayments={isOnlinePaymentEnabled()}
      scheduleDays={scheduleDays}
      mercadoPagoLeadMin={mercadoPagoLeadMin(settings.schedule)}
    />
  );
}
