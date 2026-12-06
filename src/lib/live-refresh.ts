/**
 * Política de actualización de las pantallas en vivo (pedidos y WhatsApp).
 *
 * En producción (D1) cada pantalla consulta la versión de su topic (ver live-poll.ts) y refresca
 * solo si cambió; la consulta periódica de acá es un respaldo. En modo demo no hay versiones:
 * se consulta seguido.
 */

/** Respaldo cuando la consulta de versión del topic está activa. */
export const FALLBACK_POLL_MS = 30_000;

/** Junta ráfagas de avisos (varios cambios seguidos) en una sola consulta. */
export const PING_DEBOUNCE_MS = 250;

export const TOPIC_ALL_ORDERS = "orders";

/** Habilitación diaria de repartidores: solicitudes y respuestas del admin. */
export const TOPIC_COURIER_SHIFTS = "courier_shifts";

export function orderTopic(orderId: string): string {
  return `order:${orderId}`;
}

// Canales de WhatsApp. Igual que los de pedidos: el aviso no trae datos.

/** Lista de conversaciones: cualquier conversación o mensaje nuevo/actualizado. */
export const TOPIC_WA_CONVERSATIONS = "wa_conversations";

/** Hilo de una conversación: sus mensajes y su estado (toma humana). */
export function waConversationTopic(conversationId: string): string {
  return `wa_conversation:${conversationId}`;
}

/** Historial de campañas y su avance de envío. */
export const TOPIC_WA_CAMPAIGNS = "wa_campaigns";

export interface LivePlan {
  /** Si hay que suscribirse al canal en tiempo real. */
  subscribe: boolean;
  /** Cada cuánto consultar; null = no consultar periódicamente. */
  pollMs: number | null;
}

export function planLiveRefresh(options: { demo: boolean; enabled: boolean; demoPollMs: number }): LivePlan {
  if (!options.enabled) return { subscribe: false, pollMs: null };
  if (options.demo) return { subscribe: false, pollMs: options.demoPollMs };
  return { subscribe: true, pollMs: FALLBACK_POLL_MS };
}
