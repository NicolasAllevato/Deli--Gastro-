/**
 * Promociones del sitio web editables desde la app (tabla D1 `site_promotions`, migración 0030). Solo staff.
 * `PromosSource` (lib/gambeta/promos.ts) es lo único que ve el publicador: así se prueba con una base real en memoria.
 */
import { requireStaff, type Actor } from "./actor.ts";
import { nowIso, type SqlDatabase } from "./sql.ts";

export interface PromoItem {
  product_id: string | null;
  quantity: number;
  variant_id: string | null;
  choice_group: string | null;
  notes: string | null;
}

export interface PromoRow {
  id: string;
  siteId: string | null;
  name: string;
  description: string;
  items: PromoItem[];
  startAt: string | null;
  endAt: string | null;
  terms: string;
  imageUrl: string;
  imageSiteUrl: string;
  price: number | null;
  channel: string | null;
  active: boolean;
  sortOrder: number | null;
  updatedAt: string;
  pushedAt: string | null;
  lastError: string | null;
}

/** Lo que edita el admin (sin los campos que maneja el publicador). */
export type PromoEdit = Pick<PromoRow, "name" | "description" | "items" | "startAt" | "endAt" | "terms" | "imageUrl" | "price" | "active">;

export interface PromoPush {
  /** null = no cambia `pushed_at` (un error no cuenta como publicado). */
  pushedAt: string | null;
  error: string | null;
  /** Al dar de alta una promo nueva en el sitio. */
  siteId?: string;
  /** URL del sitio que corresponde a `image_url` tras subir la foto. */
  imageSiteUrl?: string;
}

export type ImportedPromo = Omit<PromoRow, "updatedAt" | "pushedAt" | "lastError">;

export interface PromosSource {
  list(): Promise<PromoRow[]>;
  /** Reclama el alta de una promo nueva; false si otra corrida la reclamó hace menos de `staleBeforeIso`. */
  claimCreate(id: string, nowIso: string, staleBeforeIso: string): Promise<boolean>;
  recordPush(id: string, push: PromoPush): Promise<void>;
  /** Inserta las promos traídas del sitio; las que ya existen (mismo `site_id`) no se tocan. Devuelve cuántas entraron. */
  insertImported(rows: readonly ImportedPromo[]): Promise<number>;
}

interface DbRow {
  id: string; site_id: string | null; name: string; description: string; items: string; start_at: string | null; end_at: string | null;
  terms: string; image_url: string; image_site_url: string; price: number | null; channel: string | null; active: number;
  sort_order: number | null; updated_at: string; pushed_at: string | null; last_error: string | null;
}

const COLS =
  "id, site_id, name, description, items, start_at, end_at, terms, image_url, image_site_url, price, channel, active, sort_order, updated_at, pushed_at, last_error";

function parseItems(raw: string): PromoItem[] {
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? (v as PromoItem[]) : [];
  } catch {
    return [];
  }
}

const toRow = (r: DbRow): PromoRow => ({
  id: r.id, siteId: r.site_id, name: r.name, description: r.description, items: parseItems(r.items), startAt: r.start_at, endAt: r.end_at,
  terms: r.terms, imageUrl: r.image_url, imageSiteUrl: r.image_site_url, price: r.price, channel: r.channel, active: r.active === 1,
  sortOrder: r.sort_order, updatedAt: r.updated_at, pushedAt: r.pushed_at, lastError: r.last_error,
});

export function createPromosRepo(db: SqlDatabase, actor: Actor) {
  requireStaff(actor);

  const getRow = async (id: string): Promise<PromoRow | null> => {
    const r = await db.prepare(`SELECT ${COLS} FROM site_promotions WHERE id = ?`).bind(id).first<DbRow>();
    return r ? toRow(r) : null;
  };

  const source: PromosSource = {
    async list() {
      const { results } = await db.prepare(`SELECT ${COLS} FROM site_promotions ORDER BY COALESCE(sort_order, 1000000), created_at`).all<DbRow>();
      return results.map(toRow);
    },

    async claimCreate(id, now, staleBefore) {
      const r = await db
        .prepare("UPDATE site_promotions SET creating_at = ? WHERE id = ? AND site_id IS NULL AND (creating_at IS NULL OR creating_at < ?)")
        .bind(now, id, staleBefore)
        .run();
      return r.meta.changes === 1;
    },

    async recordPush(id, push) {
      await db
        .prepare(
          `UPDATE site_promotions SET pushed_at = COALESCE(?, pushed_at), last_error = ?, site_id = COALESCE(?, site_id),
                  image_site_url = COALESCE(?, image_site_url), creating_at = NULL WHERE id = ?`,
        )
        .bind(push.pushedAt, push.error, push.siteId ?? null, push.imageSiteUrl ?? null, id)
        .run();
    },

    async insertImported(rows) {
      if (rows.length === 0) return 0;
      const now = nowIso();
      const results = await db.batch(
        rows.map((r) =>
          db
            .prepare(
              `INSERT OR IGNORE INTO site_promotions (id, site_id, name, description, items, start_at, end_at, terms, image_url, image_site_url,
                      price, channel, active, sort_order, created_at, updated_at, pushed_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .bind(
              r.id, r.siteId, r.name, r.description, JSON.stringify(r.items), r.startAt, r.endAt, r.terms, r.imageUrl, r.imageSiteUrl,
              r.price, r.channel, r.active ? 1 : 0, r.sortOrder, now, now, now,
            ),
        ),
      );
      return results.reduce((n, x) => n + x.meta.changes, 0);
    },
  };

  return {
    source,
    get: getRow,
    /** Alta (id null) o edición de lo que el admin puede cambiar. Devuelve la fila guardada; null si el id no existe. */
    async save(id: string | null, e: PromoEdit, newId: () => string = () => crypto.randomUUID()): Promise<PromoRow | null> {
      const now = nowIso();
      const values = [e.name, e.description, JSON.stringify(e.items), e.startAt, e.endAt, e.terms, e.imageUrl, e.price, e.active ? 1 : 0] as const;
      if (id === null) {
        const fresh = newId();
        await db
          .prepare(
            `INSERT INTO site_promotions (name, description, items, start_at, end_at, terms, image_url, price, active, id, sort_order, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM site_promotions), ?, ?)`,
          )
          .bind(...values, fresh, now, now)
          .run();
        return getRow(fresh);
      }
      const r = await db
        .prepare(
          // Si la foto cambia, el par app↔sitio deja de valer (image_site_url vuelve a vacío y la foto se sube de nuevo).
          `UPDATE site_promotions SET name = ?, description = ?, items = ?, start_at = ?, end_at = ?, terms = ?, image_url = ?, price = ?, active = ?,
                  image_site_url = CASE WHEN image_url = ? THEN image_site_url ELSE '' END, updated_at = ? WHERE id = ?`,
        )
        .bind(...values, e.imageUrl, now, id)
        .run();
      return r.meta.changes === 1 ? getRow(id) : null;
    },
    /** Solo se borran las promos que nunca llegaron al sitio (las demás se desactivan). */
    async removeUnpublished(id: string): Promise<boolean> {
      const r = await db.prepare("DELETE FROM site_promotions WHERE id = ? AND site_id IS NULL").bind(id).run();
      return r.meta.changes === 1;
    },
  };
}

export type PromosRepo = ReturnType<typeof createPromosRepo>;
