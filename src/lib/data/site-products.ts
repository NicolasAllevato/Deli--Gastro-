/**
 * Productos de la carta del sitio web editables desde la app (tabla D1 `site_products`, migración 0031). Solo staff.
 * Guarda la lista COMPLETA de variantes y precios de cada producto (el sitio reemplaza las listas en cada PUT).
 * `ProductsSource` (lib/gambeta/products.ts) es lo único que ve el publicador.
 */
import { requireStaff, type Actor } from "./actor.ts";
import { nowIso, type SqlDatabase } from "./sql.ts";

export interface EditVariant {
  /** Id del sitio, o `new:x` si todavía no se publicó. */
  id: string;
  label: string;
}

export interface EditPrice {
  id: string;
  variantId: string | null;
  channel: string;
  /** null = «Consultar». */
  amount: number | null;
  active: boolean;
}

export interface EditProduct {
  siteId: string;
  categoryId: string;
  name: string;
  description: string;
  reviewStatus: string | null;
  reviewNote: string | null;
  variants: EditVariant[];
  prices: EditPrice[];
}

export interface StoredProduct extends EditProduct {
  sortOrder: number;
  dirty: boolean;
  updatedAt: string;
  pushedAt: string | null;
  lastError: string | null;
}

export interface PushRecord {
  /** null = no cambia `pushed_at` (un error no cuenta como publicado). */
  pushedAt: string | null;
  error: string | null;
  /** La fila ya coincide con el sitio (no quedan bajas sin confirmar). */
  clean: boolean;
}

export interface NewIdMap {
  variants: Record<string, string>;
  prices: Record<string, string>;
}

export interface ProductsSource {
  read(): Promise<EditProduct[]>;
  recordPush(siteId: string, push: PushRecord): Promise<void>;
  /** Cambia los ids `new:x` por los reales que le dio el sitio. */
  rekey(siteId: string, ids: NewIdMap): Promise<void>;
  /** Reemplaza una fila por lo que hoy tiene el sitio. */
  replaceOne(product: EditProduct): Promise<void>;
  markClean(siteIds: readonly string[], at: string): Promise<void>;
}

export interface ImportedProduct extends EditProduct {
  sortOrder: number;
}

export interface ImportResult {
  imported: number;
  /** Filas con cambios sin publicar que no se tocaron. */
  kept: number;
  removed: number;
}

export interface ProductsRepo {
  source: ProductsSource;
  list(): Promise<StoredProduct[]>;
  /** Trae lo del sitio. Sin `force`, las filas con cambios sin publicar se conservan. */
  importAll(products: readonly ImportedProduct[], force: boolean): Promise<ImportResult>;
  /** Guarda lo editado (nombre, descripción y variantes; los precios salen de Fudo). false si el producto no está registrado. */
  save(edit: Pick<EditProduct, "siteId" | "name" | "description" | "variants">): Promise<boolean>;
}

interface DbRow {
  site_id: string;
  category_id: string;
  name: string;
  description: string;
  review_status: string | null;
  review_note: string | null;
  variants: string;
  prices: string;
  sort_order: number;
  dirty: number;
  updated_at: string;
  pushed_at: string | null;
  last_error: string | null;
}

const COLS = "site_id, category_id, name, description, review_status, review_note, variants, prices, sort_order, dirty, updated_at, pushed_at, last_error";

function parseList<T>(raw: string): T[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

const fromRow = (r: DbRow): StoredProduct => ({
  siteId: r.site_id,
  categoryId: r.category_id,
  name: r.name,
  description: r.description,
  reviewStatus: r.review_status,
  reviewNote: r.review_note,
  variants: parseList<EditVariant>(r.variants),
  prices: parseList<EditPrice>(r.prices),
  sortOrder: r.sort_order,
  dirty: r.dirty === 1,
  updatedAt: r.updated_at,
  pushedAt: r.pushed_at,
  lastError: r.last_error,
});

const toEdit = (p: StoredProduct): EditProduct => ({
  siteId: p.siteId,
  categoryId: p.categoryId,
  name: p.name,
  description: p.description,
  reviewStatus: p.reviewStatus,
  reviewNote: p.reviewNote,
  variants: p.variants,
  prices: p.prices,
});

export function createProductsRepo(db: SqlDatabase, actor: Actor): ProductsRepo {
  requireStaff(actor);
  const list = async (): Promise<StoredProduct[]> =>
    (await db.prepare(`SELECT ${COLS} FROM site_products ORDER BY category_id, sort_order, rowid`).all<DbRow>()).results.map(fromRow);

  const source: ProductsSource = {
    async read() {
      return (await list()).map(toEdit);
    },

    async recordPush(siteId, push) {
      if (push.error !== null) {
        await db.prepare("UPDATE site_products SET last_error = ? WHERE site_id = ?").bind(push.error.slice(0, 300), siteId).run();
        return;
      }
      await db
        .prepare("UPDATE site_products SET last_error = NULL, pushed_at = COALESCE(?, pushed_at), dirty = CASE WHEN ? = 1 THEN 0 ELSE dirty END WHERE site_id = ?")
        .bind(push.pushedAt, push.clean ? 1 : 0, siteId)
        .run();
    },

    async rekey(siteId, ids) {
      const row = await db.prepare(`SELECT ${COLS} FROM site_products WHERE site_id = ?`).bind(siteId).first<DbRow>();
      if (!row) return;
      const p = fromRow(row);
      const variants = p.variants.map((v) => ({ ...v, id: ids.variants[v.id] ?? v.id }));
      const prices = p.prices.map((x) => ({
        ...x,
        id: ids.prices[x.id] ?? x.id,
        variantId: x.variantId === null ? null : (ids.variants[x.variantId] ?? x.variantId),
      }));
      await db
        .prepare("UPDATE site_products SET variants = ?, prices = ? WHERE site_id = ?")
        .bind(JSON.stringify(variants), JSON.stringify(prices), siteId)
        .run();
    },

    async replaceOne(product) {
      const at = nowIso();
      await db
        .prepare(
          "UPDATE site_products SET category_id = ?, name = ?, description = ?, review_status = ?, review_note = ?, variants = ?, prices = ?, dirty = 0, updated_at = ?, pushed_at = ?, last_error = NULL WHERE site_id = ?",
        )
        .bind(product.categoryId, product.name, product.description, product.reviewStatus, product.reviewNote, JSON.stringify(product.variants), JSON.stringify(product.prices), at, at, product.siteId)
        .run();
    },

    async markClean(siteIds, at) {
      if (siteIds.length === 0) return;
      await db
        .prepare("UPDATE site_products SET dirty = 0, pushed_at = COALESCE(pushed_at, ?) WHERE dirty = 1 AND site_id IN (SELECT value FROM json_each(?))")
        .bind(at, JSON.stringify(siteIds))
        .run();
    },
  };

  return {
    source,
    list,

    async importAll(products, force) {
      const at = nowIso();
      const current = new Map((await list()).map((p) => [p.siteId, p]));
      const incoming = new Set(products.map((p) => p.siteId));
      const keep = (id: string): boolean => !force && current.get(id)?.dirty === true;
      const removedIds = [...current.keys()].filter((id) => !incoming.has(id) && !keep(id));
      const toWrite = products.filter((p) => !keep(p.siteId));
      const stmts = [
        ...removedIds.map((id) => db.prepare("DELETE FROM site_products WHERE site_id = ?").bind(id)),
        ...toWrite.map((p) =>
          db
            .prepare(
              `INSERT INTO site_products (${COLS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, NULL)
               ON CONFLICT(site_id) DO UPDATE SET category_id = excluded.category_id, name = excluded.name, description = excluded.description,
                 review_status = excluded.review_status, review_note = excluded.review_note, variants = excluded.variants, prices = excluded.prices,
                 sort_order = excluded.sort_order, dirty = 0, updated_at = excluded.updated_at, pushed_at = excluded.pushed_at, last_error = NULL`,
            )
            .bind(p.siteId, p.categoryId, p.name, p.description, p.reviewStatus, p.reviewNote, JSON.stringify(p.variants), JSON.stringify(p.prices), p.sortOrder, at, at),
        ),
      ];
      if (stmts.length > 0) await db.batch(stmts);
      return { imported: toWrite.length, kept: [...current.keys()].filter(keep).length, removed: removedIds.length };
    },

    async save(edit) {
      const res = await db
        .prepare("UPDATE site_products SET name = ?, description = ?, variants = ?, dirty = 1, updated_at = ?, last_error = NULL WHERE site_id = ?")
        .bind(edit.name, edit.description, JSON.stringify(edit.variants), nowIso(), edit.siteId)
        .run();
      return res.meta.changes > 0;
    },
  };
}
