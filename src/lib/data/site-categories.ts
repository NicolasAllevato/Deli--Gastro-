/**
 * Categorías de la carta del sitio web y orden de sus productos (migración 0029). La app es dueña de estos datos una vez
 * importados con «Traer del sitio». Solo staff. Las categorías no se borran (se ocultan); los productos solo cambian de lugar.
 */
import { requireStaff, type Actor } from "./actor.ts";
import { nowIso, type SqlDatabase } from "./sql.ts";

export interface SiteCategoryRow {
  siteId: string;
  name: string;
  subtitle: string;
  visible: boolean;
  sortOrder: number;
}

export interface SiteProductOrderRow {
  siteProductId: string;
  siteCategoryId: string;
  name: string;
  sortOrder: number;
}

export interface SiteCategoriesState {
  categories: SiteCategoryRow[];
  products: SiteProductOrderRow[];
}

/** Lo que guarda la pantalla: categorías en el orden pedido y ids de producto en el orden pedido. */
export interface SaveCategoriesInput {
  categories: Array<{ siteId: string; name: string; subtitle: string; visible: boolean }>;
  productIds: string[];
}

interface CatRow { site_id: string; name: string; subtitle: string; visible: number; sort_order: number }
interface ProdRow { site_product_id: string; site_category_id: string; name: string; sort_order: number }

export interface SiteCategoriesStore {
  read(): Promise<SiteCategoriesState>;
  /** Agrega lo que la app no tiene (por id del sitio). Nunca borra, renombra ni reordena lo existente. */
  addMissing(state: SiteCategoriesState): Promise<void>;
  /** Guarda lo editado en la pantalla. Lanza si una categoría o un producto no está registrado. */
  save(input: SaveCategoriesInput): Promise<void>;
  markPushed(siteIds: readonly string[], pushedAt: string): Promise<void>;
  rekey(appId: string, siteId: string): Promise<void>;
}

export function createSiteCategoriesStore(db: SqlDatabase, actor: Actor): SiteCategoriesStore {
  requireStaff(actor);
  return {
    async read() {
      const [cats, prods] = await Promise.all([
        db.prepare("SELECT site_id, name, subtitle, visible, sort_order FROM site_categories ORDER BY sort_order, rowid").all<CatRow>(),
        db.prepare("SELECT site_product_id, site_category_id, name, sort_order FROM site_product_order ORDER BY sort_order, rowid").all<ProdRow>(),
      ]);
      return {
        categories: cats.results.map((r) => ({ siteId: r.site_id, name: r.name, subtitle: r.subtitle, visible: r.visible === 1, sortOrder: r.sort_order })),
        products: prods.results.map((r) => ({ siteProductId: r.site_product_id, siteCategoryId: r.site_category_id, name: r.name, sortOrder: r.sort_order })),
      };
    },

    async addMissing(state) {
      const at = nowIso();
      await db.batch([
        ...state.categories.map((c) =>
          db
            .prepare("INSERT INTO site_categories (site_id, name, subtitle, visible, sort_order, updated_at, pushed_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(site_id) DO NOTHING")
            .bind(c.siteId, c.name, c.subtitle, c.visible ? 1 : 0, c.sortOrder, at, at),
        ),
        ...state.products.map((p) =>
          db
            .prepare("INSERT INTO site_product_order (site_product_id, site_category_id, name, sort_order, updated_at, pushed_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(site_product_id) DO NOTHING")
            .bind(p.siteProductId, p.siteCategoryId, p.name, p.sortOrder, at, at),
        ),
      ]);
    },

    async save(input) {
      const at = nowIso();
      const existing = new Set((await db.prepare("SELECT site_id FROM site_categories").all<{ site_id: string }>()).results.map((r) => r.site_id));
      const known = new Set((await db.prepare("SELECT site_product_id FROM site_product_order").all<{ site_product_id: string }>()).results.map((r) => r.site_product_id));
      if (input.productIds.some((id) => !known.has(id))) throw new Error("Hay un producto que no está registrado en la carta del sitio.");
      if (input.categories.some((c) => !existing.has(c.siteId) && !c.siteId.startsWith("new:"))) {
        throw new Error("Hay una categoría que no está registrada en la carta del sitio.");
      }
      await db.batch([
        ...input.categories.map((c, i) =>
          existing.has(c.siteId)
            ? db
                .prepare("UPDATE site_categories SET name = ?, subtitle = ?, visible = ?, sort_order = ?, updated_at = ? WHERE site_id = ?")
                .bind(c.name, c.subtitle, c.visible ? 1 : 0, i, at, c.siteId)
            : db
                .prepare("INSERT INTO site_categories (site_id, name, subtitle, visible, sort_order, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
                .bind(c.siteId, c.name, c.subtitle, c.visible ? 1 : 0, i, at),
        ),
        ...input.productIds.map((id, i) =>
          db.prepare("UPDATE site_product_order SET sort_order = ?, updated_at = ? WHERE site_product_id = ?").bind(i, at, id),
        ),
      ]);
    },

    async markPushed(siteIds, pushedAt) {
      if (siteIds.length === 0) return;
      await db
        .prepare("UPDATE site_categories SET pushed_at = ? WHERE site_id IN (SELECT value FROM json_each(?))")
        .bind(pushedAt, JSON.stringify(siteIds))
        .run();
    },

    async rekey(appId, siteId) {
      await db.prepare("UPDATE site_categories SET site_id = ?, pushed_at = ? WHERE site_id = ?").bind(siteId, nowIso(), appId).run();
    },
  };
}
