/** Guardado de las opciones de las promos desde la app: binding D1 único (getDb). Las rutas no tocan el binding directo. */
import type { SaveOp } from "../promo-options-plan.ts";
import { applyPromoSave } from "./promo-options-sql.ts";

export const promoOptionsApp = {
  apply: async (ops: readonly SaveOp[]): Promise<void> => {
    const { getDb } = await import("./db.ts");
    await applyPromoSave(await getDb(), ops);
  },
};
