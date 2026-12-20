import type { createAdminClient } from "@/utils/db/admin";
import type { ReportOrder } from "./analytics.ts";
import { buildComboRules, type ComboRules } from "./product-sales.ts";
import type { ExportClient } from "./clientExport.ts";
import { reportableOnly } from "./channels.ts";
import { fetchAllExact, PAGE_SIZE, type Page } from "./paginate.ts";
import { fetchByCursor, type CursorPage, type PageCursor } from "./executiveZones.ts";
import { previousBounds, RANGE_KEYS } from "./range.ts";

type Db = ReturnType<typeof createAdminClient>;

const MAX_PAGES = 20;

const ORDER_COLUMNS =
  "id, client_id, status, total, delivery_fee, discount, channel, payment_method, fulfillment, fudo_source, fudo_sale_type, fudo_payment, fudo_payments, items_desc, created_at, accepted_at, ready_at, picked_up_at, delivered_at";

const cursorFilter = (c: PageCursor) => `created_at.lt."${c.created_at}",and(created_at.eq."${c.created_at}",id.lt."${c.id}")`;

/**
 * Lee todas las filas de a páginas, de la más nueva a la más vieja, con cursor (created_at, id).
 * Si llega al tope de páginas devuelve `truncated: true`: nunca corta en silencio.
 */
async function fetchAll<Row extends { id: string; created_at: string }>(
  table: "orders" | "clients" | "reviews",
  columns: string,
  window: { gte?: string; lt?: string },
  db: Db,
): Promise<{ rows: Row[]; truncated: boolean }> {
  return fetchByCursor<Row>((cursor) => {
    let query = db.from(table).select(columns);
    if (window.gte) query = query.gte("created_at", window.gte);
    if (window.lt) query = query.lt("created_at", window.lt);
    if (cursor) query = query.or(cursorFilter(cursor));
    return query
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(PAGE_SIZE) as unknown as PromiseLike<CursorPage<Row>>;
  }, PAGE_SIZE, MAX_PAGES);
}

/**
 * Desde cuándo hay que leer: el inicio del período anterior más viejo que cualquier informe compara
 * (el de «Mes pasado» vs el mes anterior). Antes de eso nada se muestra.
 */
export function reportWindowStart(now: Date = new Date()): string {
  const starts = RANGE_KEYS.map((key) => previousBounds(key, now).from);
  return starts.reduce((min, from) => (from < min ? from : min));
}

const CLIENT_COLUMNS = "id, name, phone, address, tier, total_points, wa_marketing_opt_in, created_at";

const asPage = <Row,>(q: unknown) => q as Page<Row>;

/** Clientes con todos sus datos y todos los pedidos, para la exportación. Lanza si no entra todo. */
export async function loadClientExportData(db: Db): Promise<{ clients: ExportClient[]; orders: ReportOrder[] }> {
  const [clients, orders] = await Promise.all([
    fetchAllExact<ExportClient>((upTo) => {
      let query = db.from("clients").select(CLIENT_COLUMNS);
      if (upTo) query = query.lte("created_at", upTo);
      return asPage<ExportClient>(query.order("created_at", { ascending: false }).limit(PAGE_SIZE));
    }),
    fetchAllExact<ReportOrder>((upTo) => {
      let query = db.from("orders").select(ORDER_COLUMNS);
      if (upTo) query = query.lte("created_at", upTo);
      return asPage<ReportOrder>(query.order("created_at", { ascending: false }).limit(PAGE_SIZE));
    }),
  ]);
  return {
    clients,
    orders: orders.map((o) => ({ ...o, total: Number(o.total), delivery_fee: Number(o.delivery_fee), discount: Number(o.discount ?? 0) })),
  };
}

export interface ReportData {
  /** Pedidos desde `reportWindowStart`, con sus líneas. */
  orders: ReportOrder[];
  /** Pedidos anteriores a la ventana, sin líneas: solo sirven para saber si un cliente ya había comprado. */
  history: ReportOrder[];
  clients: Array<{ id: string; name: string }>;
  priceByName: Map<string, number>;
  /** Productos de la app de categoría combo/promo (tabla "Combos"). */
  comboRules: ComboRules;
  reviews: Array<{ rating: number; created_at: string }>;
  /** Hay más pedidos o reseñas de la ventana de los que se pueden leer: los números son un mínimo. */
  truncated: boolean;
  /** El historial o la lista de clientes quedó incompleto: «nuevos vs recurrentes» y algunos nombres pueden fallar. */
  historyTruncated: boolean;
}

/** Precio actual por nombre (para estimar pedidos sin líneas guardadas) y reglas de combos por categoría. */
export async function loadProductCatalog(db: Db): Promise<{ priceByName: Map<string, number>; comboRules: ComboRules }> {
  const { data } = await db.from("products").select("id, name, price, categories(name)");
  const rows = (data ?? []) as unknown as Array<{ id: string; name: string; price: number | string; categories: { name: string } | null }>;
  return {
    priceByName: new Map(rows.map((p) => [p.name, Number(p.price)])),
    comboRules: buildComboRules(rows.map((p) => ({ id: p.id, name: p.name, category: p.categories?.name ?? null }))),
  };
}

/** Todo lo que necesitan los informes, leído una sola vez. Solo lectura. */
export async function loadReportData(db: Db, now: Date = new Date()): Promise<ReportData> {
  const since = reportWindowStart(now);
  const [orders, history, clients, reviews, products] = await Promise.all([
    // Con las líneas guardadas, las ventas por producto agrupan por product_id (ver productSalesKey).
    // `order_items(*)`: incluye las columnas de Fudo cuando existen.
    fetchAll<ReportOrder & { id: string }>("orders", `${ORDER_COLUMNS}, order_items(*)`, { gte: since }, db),
    fetchAll<ReportOrder & { id: string }>("orders", ORDER_COLUMNS, { lt: since }, db),
    fetchAll<{ id: string; name: string; created_at: string }>("clients", "id, name, created_at", {}, db),
    fetchAll<{ id: string; rating: number; created_at: string }>("reviews", "id, rating, created_at", { gte: since }, db),
    loadProductCatalog(db),
  ]);

  const toReportOrder = (o: ReportOrder): ReportOrder => ({ ...o, total: Number(o.total), delivery_fee: Number(o.delivery_fee), discount: Number(o.discount ?? 0) });
  return {
    orders: reportableOnly(orders.rows).map(toReportOrder),
    history: reportableOnly(history.rows).map(toReportOrder),
    clients: clients.rows.map((c) => ({ id: c.id, name: c.name })),
    ...products,
    reviews: reviews.rows,
    truncated: orders.truncated || reviews.truncated,
    historyTruncated: history.truncated || clients.truncated,
  };
}
