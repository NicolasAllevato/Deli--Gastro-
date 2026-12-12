import { z } from "zod";

/** Cuerpo del guardado de «Medios de pago»: solo los interruptores que cambiaron, al menos uno. */
export const paymentMethodsBodySchema = z
  .object({ efectivo: z.boolean().optional(), mercado_pago: z.boolean().optional() })
  .strict()
  .refine((body) => body.efectivo !== undefined || body.mercado_pago !== undefined);
