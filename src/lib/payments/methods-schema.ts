import { z } from "zod";

/** Cuerpo del guardado de «Medios de pago»: los dos interruptores, nada más. */
export const paymentMethodsBodySchema = z.object({ efectivo: z.boolean(), mercado_pago: z.boolean() }).strict();
