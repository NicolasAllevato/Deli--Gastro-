/** Validación de lo que manda la pantalla «Carta del sitio: categorías y orden» (PUT /api/admin/sitio/categorias). */
import { z } from "zod";
import { CATEGORY_NAME_MAX, CATEGORY_SUBTITLE_MAX } from "./categories-limits.ts";

const siteId = z.string().trim().min(1).max(80);
/** Categoría nueva creada en la pantalla: «new:» + uuid. */
const NEW_ID = /^new:[0-9a-f-]{8,40}$/i;

export const saveCategoriesSchema = z
  .object({
    /** Categorías en el orden pedido (la posición es el orden). */
    categories: z
      .array(
        z
          .object({
            siteId,
            name: z.string().trim().min(1, "Falta el nombre de la categoría.").max(CATEGORY_NAME_MAX),
            subtitle: z.string().trim().max(CATEGORY_SUBTITLE_MAX),
            visible: z.boolean(),
          })
          .strict(),
      )
      .max(100),
    /** Ids de producto del sitio en el orden pedido (la categoría de cada uno no se puede cambiar). */
    productIds: z.array(siteId).max(2000),
  })
  .strict()
  .superRefine((value, ctx) => {
    const ids = value.categories.map((c) => c.siteId);
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: "custom", message: "Hay categorías repetidas.", path: ["categories"] });
    if (new Set(value.productIds).size !== value.productIds.length) ctx.addIssue({ code: "custom", message: "Hay productos repetidos.", path: ["productIds"] });
    value.categories.forEach((c, i) => {
      if (c.siteId.startsWith("new:") && !NEW_ID.test(c.siteId)) ctx.addIssue({ code: "custom", message: "Id de categoría nueva inválido.", path: ["categories", i, "siteId"] });
    });
  });

export type SaveCategoriesBody = z.infer<typeof saveCategoriesSchema>;
