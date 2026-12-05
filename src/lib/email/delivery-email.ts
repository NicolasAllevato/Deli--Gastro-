import { buildOrderSummaryEmail, type OrderSummaryInput } from "./order-summary.ts";
import type { EmailBrand } from "./template.ts";

export interface DeliveryEmailData {
  email: string | null;
  summary: OrderSummaryInput;
}

/** Dependencias inyectables: así la lógica de «una sola vez» se prueba sin base ni proveedor de correo. */
export interface DeliveryEmailDeps {
  /** Toma la marca «ya enviado» de forma atómica; false si otro la tomó antes (o no se pudo). */
  claim(orderId: string): Promise<boolean>;
  /** Devuelve la marca si el envío falló, para que un reintento posterior pueda mandarlo. */
  release(orderId: string): Promise<void>;
  load(orderId: string): Promise<DeliveryEmailData | null>;
  brand(): Promise<EmailBrand>;
  send(message: { to: string; subject: string; text: string; html: string }): Promise<void>;
}

export type DeliveryEmailResult = "sent" | "no-email" | "duplicate" | "error";

/**
 * Manda el resumen al cliente cuando el pedido queda entregado. Nunca lanza: un fallo del correo
 * no debe romper la entrega. Sin email no consume la marca; con email se manda una sola vez.
 */
export async function sendDeliverySummary(deps: DeliveryEmailDeps, orderId: string): Promise<DeliveryEmailResult> {
  try {
    const data = await deps.load(orderId);
    const to = data?.email?.trim();
    if (!data || !to) return "no-email";
    if (!(await deps.claim(orderId))) return "duplicate";
    const message = buildOrderSummaryEmail(data.summary, await deps.brand());
    try {
      await deps.send({ to, ...message });
    } catch (error: unknown) {
      await deps.release(orderId).catch((e: unknown) => console.error("[email] no se pudo liberar la marca", orderId, e instanceof Error ? e.message : "error"));
      throw error;
    }
    return "sent";
  } catch (error: unknown) {
    console.error("[email] resumen de entrega", orderId, error instanceof Error ? error.message : "error");
    return "error";
  }
}
