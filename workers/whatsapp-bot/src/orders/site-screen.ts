/**
 * Filtro de seguridad del pedido del sitio, compartido por el turno y por la reconstrucción del hilo desde el historial:
 * lo que el filtro frena no entra al camino sin modelo, ni de nuevo cuando se lee del historial.
 */
import { inspectInbound, MAX_SITE_ORDER_CHARS, normalizeInbound } from "../guardrails.ts";
import { dropSiteNotes, parseSiteOrder, type SiteOrder } from "./site-order.ts";

/**
 * Entrada del turno: si el filtro marca el mensaje por las aclaraciones de un pedido del sitio y el resto está limpio,
 * se descartan solo las aclaraciones y el pedido sigue (`droppedNotes` para avisarle al cliente).
 */
export function screenInbound(text: string): { text: string; inbound: ReturnType<typeof inspectInbound>; droppedNotes: boolean } {
  const inbound = inspectInbound(text);
  if (inbound.verdict === "ok" || !parseSiteOrder(text)?.notes) return { text, inbound, droppedNotes: false };
  const stripped = dropSiteNotes(text);
  const again = inspectInbound(stripped);
  return again.verdict === "ok" ? { text: stripped, inbound: again, droppedNotes: true } : { text, inbound, droppedNotes: false };
}

const siteField = (label: string, value: string | null): string[] => (value ? [`${label}: ${value}`] : []);

export function siteOrderSummary(o: SiteOrder): string {
  const lines = o.lines.map((l) => {
    const head = `- ${l.qty} x ${l.name}${l.option ? ` (${l.option})` : ""}`;
    return l.components.length > 0 ? `${head} | bajo la promo (componentes u opciones elegidas): ${l.components.join("; ")}` : head;
  });
  return [
    `Pedido del sitio${o.number ? ` #${o.number}` : ""}`, ...lines,
    ...(o.total !== null ? [`Total del mensaje: $${o.total}`] : []),
    ...siteField("Entrega", o.fulfillment === "pickup" ? "retiro en el local" : o.fulfillment), ...siteField("Dirección", o.address),
    ...siteField("Pago", o.payment), ...siteField("Nombre", o.name), ...siteField("Aclaraciones", o.notes),
  ].join("\n");
}


/** Una instrucción partida en renglones o entre campos solo se ve con todo en un renglón. */
export function isSafeJoined(text: string): boolean {
  return [text, text.replace(/\s*\n\s*/g, " ")].every((t) => inspectInbound(t, MAX_SITE_ORDER_CHARS).verdict === "ok");
}

/** El resumen del pedido (todos sus campos juntos) pasa el filtro: datos inofensivos por separado pueden formar una instrucción al quedar juntos. */
export function isSafeSiteOrder(text: string): boolean {
  const order = parseSiteOrder(normalizeInbound(text));
  return order !== null && isSafeJoined(siteOrderSummary(order));
}

/** Pide hablar con una persona del local (no es solo una pregunta por su saldo). */
export const asksPerson = (text: string): boolean => /\b(persona|humano|encargad[oa]|due[ñn][oa]|gerente|alguien|atienda)\b/i.test(text.normalize("NFD").replace(/[̀-ͯ]/g, ""));
