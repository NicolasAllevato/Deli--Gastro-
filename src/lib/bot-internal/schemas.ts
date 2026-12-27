import { z } from "zod";
import { FULFILLMENTS } from "../fulfillment.ts";
import { cleanOrderName } from "../customer-name.ts";
import { REWARDS } from "../rewards-catalog.ts";

/** Topes del borde. Los precios, totales y el cliente NUNCA vienen del Worker: se derivan en el servidor. */
export const MAX_LINES = 30;
export const MAX_QTY = 500;
/** Cantidad por opción (sabores, bebidas de una promo). */
export const MAX_OPTION_QTY = 100;

const base = {
  conversationId: z.string().trim().min(1).max(64),
  /** wamid del mensaje entrante que se está respondiendo. */
  inboundWamid: z.string().trim().min(1).max(200),
};

/** Sin caracteres de control (salvo saltos de línea) y con a lo sumo un renglón en blanco seguido. */
export function cleanNotes(raw: string): string {
  const text = raw.replace(/\r\n?/g, "\n").replace(/\t/g, " ");
  // U+200D (ZWJ) y U+FE0F (VS16) se conservan: sin ellos se rompen los emojis compuestos.
  const keep = (ch: string) => ch === "\n" || ch === "‍" || ch === "️" || !/\p{C}/u.test(ch);
  const printable = Array.from(text).filter(keep).join("");
  return printable.replace(/\n{3,}/g, "\n\n").trim();
}

const quoteOption = z.object({ option_id: z.number().int().positive(), qty: z.number().int().min(1).max(MAX_OPTION_QTY) }).strict();
/** `options`: option_id = id del modificador en Fudo; qty por unidad de la línea. Los precios los pone el servidor. */
const quoteLine = z
  .object({ product_id: z.string().uuid(), qty: z.number().int().min(1).max(MAX_QTY), options: z.array(quoteOption).min(1).max(40).optional() })
  .strict();

const REWARD_IDS = REWARDS.map((r) => r.id) as [string, ...string[]];

// `.strict()`: un campo de más (clientId, price, total, rewardId…) es un 400, no se ignora en silencio.
export const quoteSchema = z
  .object({
    ...base,
    items: z.array(quoteLine).min(1).max(MAX_LINES),
    /** Obligatoria en envío; en retiro en el local no se manda (y si viene, se ignora). */
    address: z.string().trim().min(5).max(200).optional(),
    /** Por defecto envío. */
    fulfillment: z.enum(FULFILLMENTS).optional(),
    notes: z.string().max(600).transform(cleanNotes).pipe(z.string().max(300)).optional(),
    /** Pedido programado: «YYYY-MM-DDTHH:mm» en hora de Argentina. El servidor lo valida (horario, anticipación, máximo). */
    scheduled_for: z.string().trim().min(10).max(40).optional(),
    /** Canje de puntos: solo el id de la recompensa. Quién es el cliente y cuántos puntos tiene lo decide el servidor. */
    reward_id: z.enum(REWARD_IDS).optional(),
    /** Nombre que dijo el cliente (o el del pedido del sitio). Un valor inservible se ignora: nunca rechaza la cotización. */
    customer_name: z.unknown().transform((v) => cleanOrderName(v) ?? undefined).optional(),
    /** El cliente armó el pedido en el sitio y llegó por WhatsApp; `number` es su «Pedido web #N». Solo queda registrado en el pedido. */
    site_order: z.object({ number: z.number().int().positive().max(999_999_999).optional() }).strict().optional(),
  })
  .strict()
  .refine((q) => q.fulfillment === "pickup" || q.address !== undefined, { message: "Falta la dirección de entrega.", path: ["address"] });

export const confirmSchema = z
  .object({
    ...base,
    payment_method: z.string().trim().min(1).max(40),
    notes: z.string().max(600).transform(cleanNotes).pipe(z.string().max(300)).optional(),
  })
  .strict();

export const cancelSchema = z.object({ ...base, confirmed: z.boolean().optional() }).strict();

export const statusSchema = z.object(base).strict();

/** Puntos de la cuenta de esta conversación: solo los campos comunes, el teléfono sale de la conversación. */
export const pointsSchema = z.object(base).strict();

/** Reclamo nuevo creado por el bot: la app avisa al local por mail. Solo el id; el resto se lee de la base. */
export const reclamoSchema = z.object({ ...base, reclamoId: z.string().uuid() }).strict();

/**
 * Vinculación del WhatsApp con la cuenta del portal. `code`: el cliente mandó «Vincular mi cuenta: CÓDIGO». `answer`: respondió VINCULAR (yes) o NO a la pregunta. `unlink`: escribió DESVINCULAR.
 * El teléfono NUNCA viaja acá: la app lo lee de la conversación.
 */
export const linkSchema = z.discriminatedUnion("step", [
  z.object({ ...base, step: z.literal("code"), code: z.string().trim().min(1).max(16) }).strict(),
  z.object({ ...base, step: z.literal("answer"), answer: z.enum(["yes", "no"]) }).strict(),
  z.object({ ...base, step: z.literal("unlink") }).strict(),
]);

/** Consulta de cobertura de envío: solo texto libre (barrio o dirección); el local y las zonas salen de la base. */
export const areaSchema = z.object({ ...base, place: z.string().trim().min(2).max(120) }).strict();

export type BotOperation = "quote" | "confirm" | "cancel" | "status" | "points" | "reclamo" | "link" | "area";

export const SCHEMAS = { quote: quoteSchema, confirm: confirmSchema, cancel: cancelSchema, status: statusSchema, points: pointsSchema, reclamo: reclamoSchema, link: linkSchema, area: areaSchema } as const;
