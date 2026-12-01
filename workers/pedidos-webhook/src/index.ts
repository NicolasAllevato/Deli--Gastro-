import { handleOrderWebhook, type Env } from "./handler.ts";

export type { Env };

/**
 * Worker de baja latencia: recibe eventos de pedidos firmados (HMAC) y los guarda.
 * Escribe solo en el binding D1 `DB`.
 */
export default {
  fetch: (request: Request, env: Env): Promise<Response> => handleOrderWebhook(request, env),
};
