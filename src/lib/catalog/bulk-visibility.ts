/**
 * Cambio masivo de los interruptores «Mostrar en el portal» / «Mostrar en el sitio web» (PATCH /api/products con `ids`).
 * Solo toca esos dos campos: nunca precio, nombre ni «activo» (los manda Fudo).
 */
import { z } from "zod";

export const MAX_BULK_IDS = 100;

export const bulkVisibilitySchema = z
  .object({
    ids: z.array(z.string().uuid()).min(1, "No hay productos elegidos.").max(MAX_BULK_IDS, `Son demasiados productos juntos (máximo ${MAX_BULK_IDS}).`),
    show_in_portal: z.boolean().optional(),
    show_in_site: z.boolean().optional(),
  })
  .strict()
  .refine((v) => v.show_in_portal !== undefined || v.show_in_site !== undefined, { message: "Falta elegir qué cambiar." });

export type BulkVisibility = z.infer<typeof bulkVisibilitySchema>;

/** Los campos a escribir, sin los ids. */
export function bulkPatch(input: BulkVisibility): { show_in_portal?: boolean; show_in_site?: boolean } {
  return {
    ...(input.show_in_portal !== undefined ? { show_in_portal: input.show_in_portal } : {}),
    ...(input.show_in_site !== undefined ? { show_in_site: input.show_in_site } : {}),
  };
}
