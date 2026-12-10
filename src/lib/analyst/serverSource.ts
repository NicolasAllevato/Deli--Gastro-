import { createAdminClient } from "@/utils/db/admin";
import { analystApp, systemActor } from "@/lib/data";
import { loadGoogleReviews } from "@/lib/google-reviews/server";
import { readConfig } from "@/lib/orders-server";
import { listZones } from "@/lib/zones-server";
import { reportableOnly } from "@/lib/reports/channels";
import { loadReportData } from "@/lib/reports/data";
import type { ExecutiveOrder } from "@/lib/reports/executive";
import { fetchByCursor, type CursorPage, type OrderCoords, type PageCursor, type ReviewRow } from "@/lib/reports/executiveZones";
import { once } from "./cache";
import type { AnalystSource, CatalogProduct, ExecutiveData, GoogleSummary } from "./types";

type Db = ReturnType<typeof createAdminClient>;

const PAGE_SIZE = 1000;
const MAX_PAGES = 20;
const EXEC_DAYS = 62;
const DAY_MS = 86_400_000;
const EXEC_COLUMNS =
  "id, status, total, channel, fudo_source, fudo_sale_type, created_at, updated_at, ready_at, delivered_at, delivered_in_app, delivery_lat, delivery_lng";

const cursorFilter = (c: PageCursor) => `created_at.lt."${c.created_at}",and(created_at.eq."${c.created_at}",id.lt."${c.id}")`;

async function loadExecutive(db: Db, now: Date): Promise<ExecutiveData> {
  const since = new Date(now.getTime() - EXEC_DAYS * DAY_MS).toISOString();
  const [orders, reviews, zones] = await Promise.all([
    fetchByCursor<ExecutiveOrder & OrderCoords & { created_at: string }>((cursor) => {
      let q = db.from("orders").select(EXEC_COLUMNS).gte("created_at", since);
      if (cursor) q = q.or(cursorFilter(cursor));
      return q.order("created_at", { ascending: false }).order("id", { ascending: false }).limit(PAGE_SIZE) as unknown as PromiseLike<CursorPage<ExecutiveOrder & OrderCoords & { created_at: string }>>;
    }, PAGE_SIZE, MAX_PAGES),
    fetchByCursor<ReviewRow & { id: string }>((cursor) => {
      let q = db.from("reviews").select("id, order_id, rating, feedback, created_at").gte("created_at", since);
      if (cursor) q = q.or(cursorFilter(cursor));
      return q.order("created_at", { ascending: false }).order("id", { ascending: false }).limit(PAGE_SIZE) as unknown as PromiseLike<CursorPage<ReviewRow & { id: string }>>;
    }, PAGE_SIZE, MAX_PAGES),
    listZones(db),
  ]);
  const sellable = reportableOnly(orders.rows);
  for (const row of sellable) row.total = Number(row.total);
  return { orders: sellable, zones, reviews: reviews.rows, truncated: orders.truncated || reviews.truncated };
}

async function loadCatalog(db: Db): Promise<CatalogProduct[]> {
  const { data } = await db.from("products").select("id, name, price, is_active, categories(name)");
  const rows = (data ?? []) as unknown as Array<{ id: string; name: string; price: number | string; is_active: boolean; categories: { name: string } | null }>;
  return rows.map((p) => ({ id: p.id, name: p.name, price: Number(p.price), active: p.is_active !== false, category: p.categories?.name ?? null }));
}

async function loadGoogle(): Promise<GoogleSummary> {
  const result = await loadGoogleReviews();
  if (result.status === "ok") {
    return { status: "ok", rating: result.data.rating, totalCount: result.data.totalCount, recentAverage: result.data.recentAverage };
  }
  return { status: "unavailable", reason: result.status === "not_configured" ? "Google no está conectado." : "No se pudieron leer las reseñas de Google." };
}

/** Fuente de datos de producción del analista: todo perezoso, de solo lectura y con una sola lectura por consulta. */
export function createServerSource(now: Date = new Date()): AnalystSource {
  const db = createAdminClient();
  const actor = systemActor("analista de informes: lecturas agregadas ya autorizadas por guardAdmin");
  return {
    now,
    report: once(() => loadReportData(db)),
    executive: once(() => loadExecutive(db, now)),
    catalog: once(() => loadCatalog(db)),
    config: once(() => readConfig(db)),
    reclamos: (w) => analystApp.reclamos(actor, w),
    fudoSync: (w) => analystApp.fudoSync(actor, w),
    sitePublish: (w) => analystApp.sitePublish(actor, w),
    orderHealth: (w) => analystApp.orderHealth(actor, w, now),
    bot: (w) => analystApp.bot(actor, w),
    loyalty: (w) => analystApp.loyalty(actor, w),
    couriers: (w, days) => analystApp.couriers(actor, w, days),
    inactive: () => analystApp.inactive(actor, now),
    google: once(loadGoogle),
  };
}
