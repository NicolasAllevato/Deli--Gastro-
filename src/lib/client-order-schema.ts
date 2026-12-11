import { z } from "zod";
import { ADDRESS_LIMITS } from "./client-address.ts";

/** Opciones de una línea (sabores de la docena, bebidas de una promo): el servidor las valida contra el catálogo. */
export const lineOptionSchema = z.object({
  option_id: z.number().int().positive(),
  qty: z.number().int().min(1).max(50),
});

export const orderItemSchema = z.object({
  productId: z.string().uuid(),
  qty: z.number().int().min(1).max(20),
  options: z.array(lineOptionSchema).max(40).optional(),
});

const field = (max: number) => z.string().trim().max(max);

/** Dirección en campos separados; el texto de la dirección se arma en el servidor con estos campos. */
export const addressFormSchema = z.object({
  street: field(ADDRESS_LIMITS.street).min(3, "Indicá la calle"),
  number: field(ADDRESS_LIMITS.number).min(1, "Indicá la altura"),
  floor: field(ADDRESS_LIMITS.floor).default(""),
  between: field(ADDRESS_LIMITS.between).default(""),
  locality: field(ADDRESS_LIMITS.locality).min(2, "Indicá la localidad"),
  notes: field(ADDRESS_LIMITS.notes).default(""),
});
