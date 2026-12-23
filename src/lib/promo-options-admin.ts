/** Lectura y guardado de «Qué elige el cliente» (Admin → Promos del día). Solo staff: la ruta autentica; acá se valida y se escribe. */
import { z } from "zod";
import type { createAdminClient } from "@/utils/db/admin";
import { docenaConfigFrom, loadEligibleProducts } from "@/lib/order-options-server";
import { planPromoSave, type SaveOp } from "@/lib/promo-options-plan";
import { isFudoPromo } from "@/lib/promos-schedule";
import {
  MAX_GROUPS_PER_PROMO,
  MAX_GROUP_QUANTITY,
  MAX_ITEMS_PER_GROUP,
  MAX_OPTIONS_PER_UNIT,
  optionsPerUnitMessage,
  promoOptionProblems,
  type EligibleProduct,
  type PromoGroupRow,
  type PromoItemRow,
  type PromoProblem,
} from "@/lib/promo-options";

type Db = ReturnType<typeof createAdminClient>;

export const promoOptionsInputSchema = z.object({
  product_fudo_id: z.number().int().positive(),
  groups: z
    .array(
      z.object({
        id: z.number().int().positive().optional(),
        name: z.string().trim().min(1, "Cada grupo necesita un nombre (ej. «Bebida»).").max(40, "El nombre del grupo admite hasta 40 caracteres."),
        quantity: z.number().int().min(1, "La cantidad a elegir es 1 o más.").max(MAX_GROUP_QUANTITY, `La cantidad a elegir llega hasta ${MAX_GROUP_QUANTITY}.`),
        items: z.array(z.number().int().positive()).max(MAX_ITEMS_PER_GROUP, `Cada grupo admite hasta ${MAX_ITEMS_PER_GROUP} productos.`),
      }),
    )
    .max(MAX_GROUPS_PER_PROMO, `Cada promo admite hasta ${MAX_GROUPS_PER_PROMO} grupos.`),
}).superRefine((input, ctx) => {
  const total = input.groups.reduce((sum, g) => sum + g.quantity, 0);
  if (total > MAX_OPTIONS_PER_UNIT) ctx.addIssue({ code: "custom", path: ["groups"], message: optionsPerUnitMessage(total) });
});
export type PromoOptionsInput = z.infer<typeof promoOptionsInputSchema>;

export class PromoOptionsError extends Error {}

export interface AdminPromoGroup {
  id: number;
  name: string;
  quantity: number;
  items: Array<{ id: number; fudo_id: number; name: string; active: boolean }>;
}

export interface AdminPromo {
  fudo_id: number;
  product_id: string;
  name: string;
  price: number;
  groups: AdminPromoGroup[];
  /** Grupos que hoy trae Fudo para esta promo: se reemplazan en cuanto se define uno propio. */
  fudo_groups: Array<{ name: string; min: number | null; max: number | null }>;
  problems: PromoProblem[];
}

export interface AdminPromoOptions {
  promos: AdminPromo[];
  catalog: Array<{ fudo_id: number; name: string }>;
}

const live = (v: boolean | number | null | undefined): boolean => v !== false && v !== 0;

async function must<T>(res: PromiseLike<{ data: T | null; error: { message: string } | null }>, what: string): Promise<T> {
  const { data, error } = await res;
  if (error) throw new Error(`${what}: ${error.message}`);
  return (data ?? ([] as unknown as T)) as T;
}

export async function loadAdminPromoOptions(db: Db): Promise<AdminPromoOptions> {
  const [products, categories, configRows, groups, items, eligible, fudoLinks, fudoGroups] = await Promise.all([
    must(db.from("products").select("id, name, price, fudo_id, category_id, is_active").limit(5000), "productos"),
    must(db.from("categories").select("id, name").limit(1000), "categorías"),
    must(db.from("global_config").select("key, value").in("key", ["docena_fudo_id", "docena_unidades", "empanada_gustos_map"]), "configuración"),
    must(db.from("promo_option_groups").select("id, product_fudo_id, name, quantity, position").limit(2000), "grupos de promos"),
    must(db.from("promo_option_items").select("id, group_id, product_fudo_id, position").limit(20000), "productos de los grupos"),
    loadEligibleProducts(db, null),
    must(db.from("fudo_product_groups").select("product_fudo_id, group_fudo_id").limit(5000), "grupos de Fudo"),
    must(db.from("fudo_modifier_groups").select("fudo_id, name, min_qty, max_qty").limit(2000), "grupos de Fudo"),
  ]);
  const docena = docenaConfigFrom(Object.fromEntries(configRows.map((r) => [r.key, r.value])));
  const categoryName = new Map(categories.map((c) => [c.id, c.name]));
  const fudoGroupById = new Map(fudoGroups.map((g) => [Number(g.fudo_id), g]));
  const promos: AdminPromo[] = products
    .filter((p) => p.fudo_id != null && live(p.is_active) && Number(p.fudo_id) !== docena?.docenaFudoId)
    .filter((p) => isFudoPromo({ name: p.name, category: p.category_id ? categoryName.get(p.category_id) : null }))
    .map((p) => {
      const own = (groups as PromoGroupRow[]).filter((g) => Number(g.product_fudo_id) === Number(p.fudo_id)).sort((a, b) => a.position - b.position || a.id - b.id);
      const adminGroups = own.map((g) => ({
        id: g.id,
        name: g.name,
        quantity: g.quantity,
        items: (items as PromoItemRow[])
          .filter((i) => i.group_id === g.id)
          .sort((a, b) => a.position - b.position || a.id - b.id)
          .map((i) => ({ id: i.id, fudo_id: Number(i.product_fudo_id), name: eligible.get(Number(i.product_fudo_id))?.name ?? "Producto que ya no existe en Fudo", active: eligible.get(Number(i.product_fudo_id))?.active ?? false })),
      }));
      return {
        fudo_id: Number(p.fudo_id),
        product_id: p.id,
        name: p.name,
        price: Number(p.price),
        groups: adminGroups,
        fudo_groups: fudoLinks
          .filter((l) => Number(l.product_fudo_id) === Number(p.fudo_id))
          .flatMap((l) => {
            const g = fudoGroupById.get(Number(l.group_fudo_id));
            return g ? [{ name: g.name, min: g.min_qty, max: g.max_qty }] : [];
          }),
        problems: promoOptionProblems(adminGroups),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, "es"));
  const catalog = [...eligible.values()].filter((e) => e.active).map((e) => ({ fudo_id: e.fudo_id, name: e.name })).sort((a, b) => a.name.localeCompare(b.name, "es"));
  return { promos, catalog };
}

/** Valida contra Fudo antes de escribir nada: ningún error deja la promo a medio guardar. */
export function checkPromoOptionsInput(input: PromoOptionsInput, promoFudoIds: ReadonlySet<number>, eligible: ReadonlyMap<number, EligibleProduct>): void {
  if (!promoFudoIds.has(input.product_fudo_id)) throw new PromoOptionsError("Esa promo no existe o ya no está activa.");
  for (const g of input.groups) {
    if (g.items.length === 0) throw new PromoOptionsError(`«${g.name}» necesita al menos un producto para elegir.`);
    if (new Set(g.items).size !== g.items.length) throw new PromoOptionsError(`«${g.name}» tiene un producto repetido.`);
    for (const fudoId of g.items) {
      const product = eligible.get(fudoId);
      if (!product) throw new PromoOptionsError(`En «${g.name}» hay un producto que no viene de Fudo.`);
      if (!product.active) throw new PromoOptionsError(`«${product.name}» ya no está activo en Fudo: quitalo de «${g.name}».`);
    }
  }
}

type Write = PromiseLike<{ error: { message: string } | null }>;

/** Demo y tests: el mismo plan, sentencia por sentencia sobre la base en memoria (que no tiene transacciones). */
export async function applyPlanInMemory(db: Db, ops: readonly SaveOp[]): Promise<void> {
  const run = async (what: string, op: Write) => {
    const { error } = await op;
    if (error) throw new Error(`${what}: ${error.message}`);
  };
  for (const op of ops) {
    switch (op.kind) {
      case "deleteItemsOfGroups": await run("borrar productos", db.from("promo_option_items").delete().in("group_id", op.groupIds)); break;
      case "deleteGroups": await run("borrar grupos", db.from("promo_option_groups").delete().in("id", op.ids)); break;
      case "deleteItems": await run("quitar productos", db.from("promo_option_items").delete().in("id", op.ids)); break;
      case "insertGroup": await run("crear grupo", db.from("promo_option_groups").insert({ id: op.id, product_fudo_id: op.productFudoId, name: op.name, quantity: op.quantity, position: op.position })); break;
      case "updateGroup": await run("actualizar grupo", db.from("promo_option_groups").update({ name: op.name, quantity: op.quantity, position: op.position }).eq("id", op.id)); break;
      case "insertItem": await run("agregar producto", db.from("promo_option_items").insert({ id: op.id, group_id: op.groupId, product_fudo_id: op.productFudoId, position: op.position })); break;
      case "updateItem": await run("ordenar productos", db.from("promo_option_items").update({ position: op.position }).eq("id", op.id)); break;
    }
  }
}

/**
 * Valida contra Fudo y arma el plan; `apply` lo escribe (en D1, en un solo batch: o se guarda todo o nada). Conserva los ids
 * de lo que sigue igual, así los carritos guardados no se rompen.
 */
export async function savePromoOptions(db: Db, input: PromoOptionsInput, apply: (ops: readonly SaveOp[]) => Promise<void> = (ops) => applyPlanInMemory(db, ops)): Promise<{ groups: number }> {
  const { promos } = await loadAdminPromoOptions(db);
  const eligible = await loadEligibleProducts(db, null);
  checkPromoOptionsInput(input, new Set(promos.map((p) => p.fudo_id)), eligible);

  const [mine, allGroups, allItems] = await Promise.all([
    must(db.from("promo_option_groups").select("id").eq("product_fudo_id", input.product_fudo_id), "grupos"),
    must(db.from("promo_option_groups").select("id").limit(20000), "grupos"),
    must(db.from("promo_option_items").select("id, group_id, product_fudo_id").limit(100000), "productos de los grupos"),
  ]);
  const mineIds = new Set(mine.map((g) => g.id));
  const ops = planPromoSave(
    { groups: mine, items: allItems.filter((i) => mineIds.has(i.group_id)) },
    input,
    { groups: new Set(allGroups.map((g) => g.id)), items: new Set(allItems.map((i) => i.id)) },
  );
  await apply(ops);
  return { groups: input.groups.length };
}
