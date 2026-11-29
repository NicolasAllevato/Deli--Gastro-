/** Los precios y el estado activo salen de Fudo: el guardado solo lleva nombre, descripción y variantes.
 * Validación del guardado de un producto del sitio desde la pantalla (también la usan los tests). */
import { z } from "zod";

export const PRODUCT_NAME_MAX = 160;
export const PRODUCT_DESCRIPTION_MAX = 1000;
export const VARIANT_LABEL_MAX = 80;
const idText = z.string().trim().min(1).max(64);

const variantSchema = z.object({ id: idText, label: z.string().trim().min(1, "Cada variante necesita un nombre.").max(VARIANT_LABEL_MAX) }).strict();
export const saveProductSchema = z
  .object({
    siteId: idText,
    name: z.string().trim().min(1, "El producto necesita un nombre.").max(PRODUCT_NAME_MAX),
    description: z.string().max(PRODUCT_DESCRIPTION_MAX).default(""),
    variants: z.array(variantSchema).max(20, "Demasiadas variantes."),
    /** El usuario vio y confirmó las bajas de variantes/precios (diálogo de la pantalla). */
    confirmDeletes: z.boolean().default(false),
  })
  .strict()
  .superRefine((v, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: "custom", message });
    const variantIds = new Set(v.variants.map((x) => x.id));
    if (variantIds.size !== v.variants.length) fail("Hay variantes repetidas.");
    if (new Set(v.variants.map((x) => x.label.toLowerCase())).size !== v.variants.length) fail("Dos variantes tienen el mismo nombre.");
  });

export type SaveProductInput = z.infer<typeof saveProductSchema>;

export const publishProductsSchema = z.object({ siteIds: z.array(idText).min(1).max(20) }).strict();
export const importProductsSchema = z.object({ force: z.boolean().default(false) }).strict();
