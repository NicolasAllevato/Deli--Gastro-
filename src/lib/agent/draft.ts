import { z } from "zod";

/**
 * Borrador del pedido que arma el agente. Vive en `wa_conversations.state`, del lado
 * del servidor: los precios y el envío salen de `quote_order`, nunca de lo que el
 * modelo diga después. `confirm_order` solo crea lo que está acá.
 */
const draftSchema = z.object({
  items: z
    .array(
      z.object({
        productId: z.string().min(1),
        qty: z.number().int().min(1).max(100),
        /** Sabores de la docena / bebidas de una promo, ya validados por `quote_order`. `qty` por unidad. */
        options: z.array(z.object({ option_id: z.number().int().positive(), qty: z.number().int().min(1).max(100) })).min(1).max(40).optional(),
      }),
    )
    .min(1)
    .max(30),
  /** Retiro en el local: sin dirección ni coordenadas. Ausente = envío. */
  fulfillment: z.enum(["delivery", "pickup"]).optional(),
  address: z.string().min(1).max(200).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  fee: z.number().finite().nonnegative(),
  subtotal: z.number().finite().nonnegative(),
  minOrder: z.number().finite().nonnegative(),
  /** Saldo a favor (pesos) que se mostró aplicado en la cotización: el total que el cliente aceptó ya lo descuenta. */
  creditApplied: z.number().finite().nonnegative().optional(),
  /** Canje de puntos cotizado y lo que descuenta: se vuelve a validar al confirmar. Ausentes en borradores viejos o sin canje. */
  rewardId: z.string().min(1).max(40).optional(),
  rewardDiscount: z.number().finite().nonnegative().optional(),
  /** Indicaciones del cliente dichas al armar el pedido («sin cebolla», «tocar timbre»): pasan a orders.notes al confirmar. */
  notes: z.string().min(1).max(300).optional(),
  /** Nombre dicho por el cliente (ya limpio): con él se crea su ficha al confirmar. Ausente en borradores viejos o si no lo dio. */
  customerName: z.string().min(1).max(60).optional(),
  /** De dónde vino el pedido cuando no se armó hablando con el bot («Pedido del sitio #57»): va a la bitácora del pedido. */
  origin: z.string().min(1).max(60).optional(),
  /** Pedido programado: hora pedida (ISO UTC), ya validada contra el horario y la anticipación. Ausente = lo antes posible. */
  scheduledFor: z.string().min(1).max(40).optional(),
  /** Mensaje del cliente que disparó la cotización. */
  quotedByMessageId: z.string().min(1),
  /** Cuándo se cotizó (ISO): pasado el vencimiento hay que volver a cotizar. */
  quotedAt: z.string().min(1),
}).refine((d) => d.fulfillment === "pickup" || (d.address !== undefined && d.lat !== undefined && d.lng !== undefined), {
  message: "Un envío necesita dirección y coordenadas.",
});

/** Una cotización más vieja que esto ya no se puede confirmar. */
export const DRAFT_TTL_MS = 30 * 60 * 1000;

export type OrderDraft = z.infer<typeof draftSchema>;

export function parseDraft(state: unknown): OrderDraft | null {
  if (typeof state !== "object" || state === null) return null;
  const parsed = draftSchema.safeParse((state as { draft?: unknown }).draft);
  return parsed.success ? parsed.data : null;
}

/** Copia del estado con el borrador reemplazado (o borrado con `null`). */
export function withDraft(state: unknown, draft: OrderDraft | null): Record<string, unknown> {
  const base = typeof state === "object" && state !== null ? (state as Record<string, unknown>) : {};
  const rest = Object.fromEntries(Object.entries(base).filter(([key]) => key !== "draft"));
  return draft ? { ...rest, draft } : rest;
}

export type ConfirmCheck = { ok: true; draft: OrderDraft } | { ok: false; reason: string; code: "no_draft" | "expired" | "not_confirmed" };

/**
 * Un pedido solo se crea si el cliente respondió DESPUÉS de ver la cotización:
 * el turno que cotizó no puede ser el mismo que confirma.
 */
export function mayConfirm(draft: OrderDraft | null, currentMessageId: string, now: Date = new Date()): ConfirmCheck {
  if (!draft) return { ok: false, reason: "No hay un pedido cotizado. Usá quote_order primero.", code: "no_draft" };
  if (now.getTime() - new Date(draft.quotedAt).getTime() > DRAFT_TTL_MS) {
    return { ok: false, reason: "La cotización venció. Volvé a cotizar el pedido con quote_order.", code: "expired" };
  }
  if (draft.quotedByMessageId === currentMessageId) {
    return {
      ok: false,
      reason: "El cliente todavía no confirmó. Mostrale el resumen con el total y esperá su respuesta.",
      code: "not_confirmed",
    };
  }
  return { ok: true, draft };
}

/** Lo que paga el cliente según el borrador: subtotal y envío, menos el canje y el saldo a favor. */
export function draftTotal(draft: Pick<OrderDraft, "subtotal" | "fee" | "rewardDiscount" | "creditApplied">): number {
  return draft.subtotal + draft.fee - (draft.rewardDiscount ?? 0) - (draft.creditApplied ?? 0);
}
