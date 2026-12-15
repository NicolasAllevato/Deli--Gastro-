export const dynamic = "force-dynamic";

import { requireClientPage } from "@/lib/auth/clientPage";
import { isDemoMode } from "@/lib/demo/mode";
import { readConfig } from "@/lib/orders-server";
import { availableCredit } from "@/lib/credit-server";
import { loadAvailableMethods } from "@/lib/payments/available-methods";
import { loadAgentSettings } from "@/lib/agent/settings";
import { closedHoursMessage, listScheduleSlots, mercadoPagoLeadMin } from "@/lib/scheduling";
import { portalClosedByHours } from "@/lib/client-order-gate";
import { isOff, isPortalVisible } from "@/lib/catalog/visibility";
import { suggestionKind, type Suggestion } from "@/lib/catalog/category-order";
import { clientAddressesApp } from "@/lib/data";
import { MAX_SAVED_ADDRESSES } from "@/lib/client-addresses-schema";
import { CHECKOUT_METHODS, type CheckoutMethod } from "@/lib/payments/methods";
import CheckoutClient from "./CheckoutClient";

const preferredOf = (value: unknown): CheckoutMethod | null => CHECKOUT_METHODS.find((m) => m === value) ?? null;

export default async function CarritoPage() {
  const { user, client, db } = await requireClientPage();
  const config = await readConfig(db);
  // Saldo a favor que se puede usar ahora (sin lo reservado en pagos pendientes): el mismo que descuenta el servidor.
  const credit = client ? await availableCredit(db, client.id) : 0;

  // Categoría de cada producto: el carrito muestra el canje con la misma regla que valida el servidor.
  const [{ data: products }, { data: categories }] = await Promise.all([
    db.from("products").select("*"),
    db.from("categories").select("id, name, is_active"),
  ]);
  const nameById = new Map((categories ?? []).map((c) => [String(c.id), String(c.name)]));
  // Sugerir solo de categorías activas; el canje sí valúa cualquier producto.
  const activeNameById = new Map((categories ?? []).filter((c) => !isOff(c.is_active)).map((c) => [String(c.id), String(c.name)]));
  const productCategories: Record<string, string> = {};
  const suggestions: Suggestion[] = [];
  for (const p of products ?? []) {
    const name = p.category_id ? nameById.get(String(p.category_id)) : undefined;
    if (name) productCategories[String(p.id)] = name;
    const activeName = p.category_id ? activeNameById.get(String(p.category_id)) : undefined;
    const kind = activeName ? suggestionKind(activeName) : null;
    if (kind && isPortalVisible(p)) {
      suggestions.push({ id: String(p.id), name: String(p.name), price: Number(p.price), image_url: String(p.image_url ?? ""), kind });
    }
  }

  // Horarios válidos para programar el pedido (los mismos que acepta el servidor y el bot).
  const settings = await loadAgentSettings(db);
  const now = new Date();
  const scheduleDays = listScheduleSlots(now, settings.hours, settings.schedule);
  const closedMessage = portalClosedByHours(settings, now) ? closedHoursMessage(settings.hours) : null;

  return (
    <CheckoutClient
      addresses={await (await clientAddressesApp(user.id)).list()}
      maxAddresses={MAX_SAVED_ADDRESSES}
      preferredPayment={preferredOf((client as { preferred_payment?: unknown } | null)?.preferred_payment)}
      defaultLocality={typeof config.localidad_default === "string" ? config.localidad_default : ""}
      paused={config.modo_pausa === true || config.tienda_activa === false}
      showSamples={isDemoMode()}
      points={client?.total_points ?? 0}
      credit={credit}
      productCategories={productCategories}
      suggestions={suggestions}
      methods={await loadAvailableMethods(db)}
      scheduleDays={scheduleDays}
      closedMessage={closedMessage}
      mercadoPagoLeadMin={mercadoPagoLeadMin(settings.schedule)}
    />
  );
}
