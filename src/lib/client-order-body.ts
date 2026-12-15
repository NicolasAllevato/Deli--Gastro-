import { z } from "zod";
import { PAYMENT_METHODS } from "@/lib/orders";
import { orderItemSchema, addressFormSchema } from "@/lib/client-order-schema";
import { ADDRESS_LABEL_MAX } from "@/lib/client-addresses-schema";
import { MAP_LABEL_MAX } from "@/lib/address-confidence";

/** Cuerpo de POST /api/client/orders. */
export const createOrderSchema = z
  .object({
    items: z.array(orderItemSchema).min(1, "El carrito está vacío").max(30),
    /** Dirección nueva (con su coordenada). Excluyente con `addressId`. */
    address: z
      .object({
        address: z.string().trim().min(5, "Indicá la dirección de entrega").max(200),
        lat: z.number().min(-90).max(90),
        lng: z.number().min(-180).max(180),
      })
      .optional(),
    /** Una dirección guardada: el servidor toma el texto y las coordenadas de la base, nunca del cuerpo. */
    addressId: z.string().uuid().optional(),
    /** Dirección en campos: si viene, el servidor arma el texto de entrega con ella y las notas llevan entre calles y referencias. */
    addressForm: addressFormSchema.optional(),
    /** Firma que /api/geocode dio al punto de una dirección nueva: sin ella (y sin el formulario) el servidor la rechaza. */
    proof: z.string().max(128).optional(),
    /** Confianza y etiqueta del punto, tal como salieron de /api/geocode: el servidor solo las cree si la firma las cubre. */
    verified: z.boolean().optional(),
    mapLabel: z.string().max(MAP_LABEL_MAX).optional(),
    /** Guardar la dirección nueva en «Mis direcciones», con un alias opcional. */
    saveAddress: z.boolean().optional(),
    addressLabel: z.string().trim().max(ADDRESS_LABEL_MAX).optional(),
    paymentMethod: z.enum(PAYMENT_METHODS),
    notes: z.string().trim().max(300).optional(),
    rewardId: z.string().min(1).max(40).optional(),
    /** Total que el cliente vio (ya con canje y saldo a favor). Si el servidor calcula otro, responde 409 sin crear nada. */
    expectedTotal: z.number().int().min(0).max(10_000_000).optional(),
    /** Pedido programado: «YYYY-MM-DDTHH:mm» en hora de Argentina. El servidor lo valida. Ausente = lo antes posible. */
    scheduledFor: z.string().trim().min(10).max(40).optional(),
  })
  .refine((v) => (v.address === undefined) !== (v.addressId === undefined), { message: "Indicá la dirección de entrega", path: ["address"] });

export type CreateOrderBody = z.infer<typeof createOrderSchema>;
