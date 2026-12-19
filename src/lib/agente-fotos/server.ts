import type { createAdminClient } from "@/utils/db/admin";
import { readConfig } from "@/lib/orders-server";
import type { UsageStore } from "@/lib/analyst/dailyCap";
import { FOTOS_USO_KEY } from "./settings";
import { MAX_PRODUCTOS_CATALOGO } from "./limits";
import type { ProductoCatalogo } from "./prompt";

type Db = ReturnType<typeof createAdminClient>;

/** Productos activos tal como los ve el modelo. Siempre salen de la base: el navegador nunca manda el catálogo. */
export async function cargarCatalogo(db: Db): Promise<ProductoCatalogo[]> {
  const [{ data: productos }, { data: categorias }] = await Promise.all([
    db.from("products").select("id, name, description, category_id").eq("is_active", true).limit(MAX_PRODUCTOS_CATALOGO * 2),
    db.from("categories").select("id, name"),
  ]);
  const nombres = new Map((categorias ?? []).map((c) => [c.id, c.name]));
  return (productos ?? [])
    .map((p) => ({ id: p.id, nombre: p.name, categoria: (p.category_id && nombres.get(p.category_id)) || "Sin categoría", descripcion: p.description ?? "" }))
    .sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
}

/** El gasto del día se acumula en `global_config`, con la misma mecánica que el analista (analyst/dailyCap). */
export function almacenUsoFotos(db: Db): UsageStore {
  return {
    read: async () => (await readConfig(db))[FOTOS_USO_KEY],
    write: async (value) => {
      const { error } = await db.from("global_config").upsert([{ key: FOTOS_USO_KEY, value: { day: value.day, usd: value.usd } }], { onConflict: "key" });
      if (error) throw new Error(error.message);
    },
  };
}
