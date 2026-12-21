/**
 * Consulta de cobertura de envío («¿llegan a Palermo?»). La app ubica el lugar y dice en qué zona cae; el texto que
 * se le dice al cliente (`reply_hint`) lo arma este código, no el modelo: el monto del recargo nunca se adelanta, sale en el resumen.
 */
import type { OrdersClient } from "./client.ts";

export interface AreaTurn {
  client: OrdersClient;
  conversationId: string;
  inboundWamid: string;
}

const NOT_FOUND_HINT = "No logro ubicar ese lugar 😕 ¿Me pasás la calle y la altura, o el barrio con otro nombre?";
const ASK_STREET = "Para confirmarlo exacto pasame calle y altura.";

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
/** «5» o «2,3»: coma decimal, como se escribe en Argentina. */
const km = (n: number): string => String(Math.round(n * 10) / 10).replace(".", ",");

/** Radio (km) hasta el que el envío no tiene cargo: la zona gratis más grande (radio de la zona o, si no viene, el «N km» de su nombre). */
export function freeEnvioKm(zones: readonly { name: string; fee: number; radiusKm?: number | null }[]): number | null {
  const radii = zones.filter((z) => z.fee === 0).map((z) => z.radiusKm ?? Number(/(\d+(?:[.,]\d+)?)\s*km\b/i.exec(z.name)?.[1]?.replace(",", ".")));
  const valid = radii.filter((r) => Number.isFinite(r) && r > 0);
  return valid.length > 0 ? Math.max(...valid) : null;
}

/** Nota fija de get_business_info: el radio máximo solo no dice que hasta cierta distancia es gratis. */
export function deliveryNote(zones: readonly { name: string; fee: number; radiusKm?: number | null }[]): string {
  const free = freeEnvioKm(zones);
  const head = free === null ? "El envío puede tener recargo según la distancia (se ve en el resumen del pedido según la dirección)." : `Hasta ${km(free)} km el envío es sin cargo; más lejos hay recargo (se ve en el resumen del pedido según la dirección).`;
  return `${head} Para un barrio o dirección puntual usá check_delivery_area.`;
}

/** Frase para el cliente a partir de la respuesta de la app. Sin ubicación pide calle y altura. */
export function areaReplyHint(data: Record<string, unknown>): string {
  if (data.found !== true || typeof data.place_name !== "string") return NOT_FOUND_HINT;
  const place = data.place_name;
  const away = num(data.km);
  const freeKm = num(data.free_km);
  const maxKm = num(data.max_km);
  const at = away === null ? "" : ` queda a ~${km(away)} km`;
  const askStreet = data.kind === "barrio" && data.near_border === true ? ` ${ASK_STREET}` : "";

  if (data.in_area !== true) {
    const limit = maxKm === null ? "" : `; hacemos envíos hasta ${km(maxKm)} km del local`;
    return `Por ahora no llegamos a ${place}${away === null ? "" : ` (queda a ~${km(away)} km)`}${limit}.${askStreet}`;
  }
  if (data.free === true) {
    return `Sí, llegamos: ${place}${at}${freeKm === null ? "" : ` y hasta ${km(freeKm)} km el envío es sin cargo`}.${askStreet}`;
  }
  const surcharge = freeKm === null
    ? "El envío tiene un recargo que vas a ver en el resumen del pedido según tu dirección."
    : `Hasta ${km(freeKm)} km el envío es sin cargo; más lejos tiene un recargo que vas a ver en el resumen del pedido según tu dirección.`;
  return `Sí, llegamos: ${place}${at}. ${surcharge}${askStreet}`;
}

/** Resultado de la herramienta: los datos de la app más la frase armada. Si la app falla, el modelo recibe un error y no inventa. */
export async function runCheckArea(turn: AreaTurn, args: unknown): Promise<unknown> {
  const raw = typeof (args as { lugar?: unknown })?.lugar === "string" ? (args as { lugar: string }).lugar : "";
  const place = raw.replace(/\s+/g, " ").trim().slice(0, 120);
  if (place.length < 2) return { ok: false, error: "Falta el barrio o la dirección." };
  if (!turn.client.checkArea) return { ok: false, error: "No puedo verificar la cobertura ahora." };
  const response = await turn.client.checkArea({ conversationId: turn.conversationId, inboundWamid: turn.inboundWamid, place });
  if (!response.ok) return { ok: false, error: "No pude verificar la cobertura ahora. Pedile la calle y la altura y decile que lo vea el local al armar el pedido." };
  return { ok: true, found: response.data.found === true, kind: response.data.kind, km: response.data.km, in_area: response.data.in_area, free: response.data.free, reply_hint: areaReplyHint(response.data) };
}
