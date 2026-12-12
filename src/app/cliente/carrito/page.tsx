export const dynamic = "force-dynamic";

import { requireClientPage } from "@/lib/auth/clientPage";
import { isDemoMode } from "@/lib/demo/mode";
import { readConfig } from "@/lib/orders-server";
import { availableCredit } from "@/lib/credit-server";
import { loadAvailableMethods } from "@/lib/payments/available-methods";
import { loadAgentSettings } from "@/lib/agent/settings";
import { listScheduleSlots, mercadoPagoLeadMin } from "@/lib/scheduling";
import { isOff, isPortalVisible } from "@/lib/catalog/visibility";
import { suggestionKind, type Suggestion } from "@/lib/catalog/category-order";
import { formatAddressText } from "@/lib/client-address";
import CheckoutClient, { type SavedAddress } from "./CheckoutClient";

/** La dirección guardada solo sirve si tiene coordenada: sin ella hay que ubicarla de nuevo. */
function savedAddressOf(client: { address?: string | null; address_street?: string | null; address_number?: string | null; address_floor?: string | null; address_between?: string | null; address_locality?: string | null; address_notes?: string | null; address_lat?: number | null; address_lng?: number | null } | null): SavedAddress | null {
  if (!client || client.address_lat == null || client.address_lng == null) return null;
  const form = {
    street: client.address_street ?? "",
    number: client.address_number ?? "",
    floor: client.address_floor ?? "",
    between: client.address_between ?? "",
    locality: client.address_locality ?? "",
    notes: client.address_notes ?? "",
  };
  const text = client.address ?? formatAddressText(form);
  if (!text) return null;
  return { form, text, lat: Number(client.address_lat), lng: Number(client.address_lng) };
}

export default async function CarritoPage() {
  const { client, db } = await requireClientPage();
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
  const scheduleDays = listScheduleSlots(new Date(), settings.hours, settings.schedule);

  return (
    <CheckoutClient
      savedAddress={savedAddressOf(client)}
      defaultLocality={typeof config.localidad_default === "string" ? config.localidad_default : ""}
      paused={config.modo_pausa === true || config.tienda_activa === false}
      showSamples={isDemoMode()}
      points={client?.total_points ?? 0}
      credit={credit}
      productCategories={productCategories}
      suggestions={suggestions}
      methods={await loadAvailableMethods(db)}
      scheduleDays={scheduleDays}
      mercadoPagoLeadMin={mercadoPagoLeadMin(settings.schedule)}
    />
  );
}
