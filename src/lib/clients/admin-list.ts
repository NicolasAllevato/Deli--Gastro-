import type { createAdminClient } from "@/utils/db/admin";
import { fetchAllExact, PAGE_SIZE, type Page } from "../reports/paginate.ts";
import { argentineMobile } from "../whatsapp/phone.ts";

type Db = ReturnType<typeof createAdminClient>;

export const CLIENTS_PER_PAGE = 50;
const PHONE_KEY_LENGTH = 10;
const MAX_QUERY_LENGTH = 60;

export const CLIENT_FILTERS = ["todos", "con_cuenta", "sin_cuenta", "aceptan", "sin_permiso", "baja"] as const;
export type ClientFilter = (typeof CLIENT_FILTERS)[number];
export const CLIENT_SORTS = ["nombre", "recientes"] as const;
export type ClientSort = (typeof CLIENT_SORTS)[number];

export interface ListParams {
  q?: string;
  filter?: ClientFilter;
  sort?: ClientSort;
  page?: number;
  /** Sin esto la búsqueda es solo por nombre (quien no puede ver teléfonos tampoco puede encontrar por ellos). */
  searchPhone?: boolean;
}

export interface AdminClient {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  tier: string;
  points: number;
  source: string;
  channel: string | null;
  createdAt: string;
  /** Número de cliente (migración 0046); null si la columna todavía no existe o es una ficha anónima. */
  clientNumber: number | null;
  /** El WhatsApp está vinculado a la cuenta (teléfono verificado). */
  phoneVerified: boolean;
  hasAccount: boolean;
  optedIn: boolean;
  unsubscribed: boolean;
  validPhone: boolean;
  orders: number;
  spent: number;
  lastOrderAt: string | null;
}

export interface AdminClientPage {
  clients: AdminClient[];
  total: number;
  page: number;
  pageSize: number;
  /** Fichas sin datos de contacto (pedidos de mostrador o de apps): no entran en la lista. */
  anonymous: number;
}

interface ClientRow {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  tier: string;
  total_points: number;
  source: string;
  channel: string | null;
  created_at: string;
  user_id: string | null;
  wa_marketing_opt_in: boolean | null;
  unsubscribed_at: string | null;
  client_number?: number | null;
  phone_verified_at?: string | null;
}

interface Header { id: string; name: string; phone_digits: string | null; created_at: string; client_number?: number | null }

const BASE_COLUMNS = "id, name, phone, email, tier, total_points, source, channel, created_at, user_id, wa_marketing_opt_in, unsubscribed_at";
const BASE_HEADERS = "id, name, phone_digits, created_at";
/** Las columnas de la migración 0046 se piden solo si existen (sin ella la lista sigue como antes). */
const NUMBERED = ", client_number, phone_verified_at";
const READ_ERROR = "No se pudieron leer los clientes.";

interface OrderRow { id: string; created_at: string; client_id: string; total: number | string }

/** Lo que cuenta de los pedidos de cada cliente: sin cancelados. */
interface OrderStats { orders: number; spent: number; lastOrderAt: string | null }

function filtered(db: Db, columns: string, filter: ClientFilter, opts?: { count?: "exact"; head?: boolean }) {
  const base = db.from("clients").select(columns, opts).eq("is_anonymous", false);
  switch (filter) {
    case "con_cuenta": return base.not("user_id", "is", null);
    case "sin_cuenta": return base.is("user_id", null);
    case "aceptan": return base.eq("wa_marketing_opt_in", true).is("unsubscribed_at", null);
    case "sin_permiso": return base.eq("wa_marketing_opt_in", false).is("unsubscribed_at", null);
    case "baja": return base.not("unsubscribed_at", "is", null);
    default: return base;
  }
}

const PHONE_LIKE = /^[\d\s+()-]+$/;

/** Todos los encabezados del filtro: SQLite ordena por bytes (minúsculas y acentos al final), así que el orden alfabético se arma acá. */
function allHeaders(db: Db, filter: ClientFilter, numbered: boolean): Promise<Header[]> {
  return fetchAllExact<Header>((upTo) => {
    const base = filtered(db, numbered ? `${BASE_HEADERS}, client_number` : BASE_HEADERS, filter);
    return (upTo ? base.lte("created_at", upTo) : base)
      .order("created_at", { ascending: false }).limit(PAGE_SIZE) as unknown as Page<Header>;
  });
}

const fold = (text: string): string => text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();

/** «123», «000123», «#123» o «N.º 123»: el número de cliente que se busca (hasta 7 dígitos); null si no tiene esa forma. */
const CLIENT_NUMBER_QUERY = /^(?:n\s*[.º°o]*\s*|#)?\s*0*(\d{1,7})$/i;
export function clientNumberQuery(q: string): number | null {
  const m = CLIENT_NUMBER_QUERY.exec(q.trim());
  return m ? Number(m[1]) : null;
}

/** Coincidencia por nombre (sin distinguir acentos ni mayúsculas), por número de cliente o, si se permite, por teléfono con o sin prefijos (+54 9). */
function matcher(q: string, searchPhone: boolean): (h: Header) => boolean {
  const name = fold(q);
  const number = clientNumberQuery(q);
  const digits = searchPhone && PHONE_LIKE.test(q) ? q.replace(/\D/g, "").slice(-PHONE_KEY_LENGTH) : "";
  return (h) =>
    fold(h.name).includes(name) ||
    (number !== null && h.client_number === number) ||
    (digits !== "" && (h.phone_digits ?? "").includes(digits));
}

const byName = (x: Header, y: Header) => x.name.localeCompare(y.name, "es") || x.id.localeCompare(y.id);
const byRecent = (x: Header, y: Header) => y.created_at.localeCompare(x.created_at) || x.id.localeCompare(y.id);

async function loadRows(db: Db, ids: string[], columns: string): Promise<ClientRow[]> {
  if (ids.length === 0) return [];
  const { data, error } = await db.from("clients").select(columns).in("id", ids);
  if (error) throw new Error(READ_ERROR);
  const rows = (data ?? []) as unknown as ClientRow[];
  return ids.flatMap((id) => rows.filter((r) => r.id === id));
}

/** Pedidos (sin cancelados) de los clientes de la página; se leen completos, nunca con un tope silencioso. */
async function orderStats(db: Db, ids: string[]): Promise<Map<string, OrderStats>> {
  const stats = new Map<string, OrderStats>();
  if (ids.length === 0) return stats;
  const orders = await fetchAllExact<OrderRow>((upTo) => {
    let query = db.from("orders").select("id, client_id, total, created_at").in("client_id", ids).neq("status", "Cancelado");
    if (upTo) query = query.lte("created_at", upTo);
    return query.order("created_at", { ascending: false }).limit(PAGE_SIZE) as unknown as Page<OrderRow>;
  });
  for (const o of orders) {
    const prev = stats.get(o.client_id) ?? { orders: 0, spent: 0, lastOrderAt: null };
    stats.set(o.client_id, {
      orders: prev.orders + 1,
      spent: prev.spent + Number(o.total),
      lastOrderAt: prev.lastOrderAt && prev.lastOrderAt > o.created_at ? prev.lastOrderAt : o.created_at,
    });
  }
  return stats;
}

/** ¿Ya está aplicada la migración 0046 (client_number)? Sin ella la lista no pide ni muestra números. */
async function hasClientNumbers(db: Db): Promise<boolean> {
  const { error } = await db.from("clients").select("client_number").limit(1);
  return !error;
}

async function anonymousCount(db: Db): Promise<number> {
  const { count, error } = await db.from("clients").select("id", { count: "exact", head: true }).eq("is_anonymous", true);
  if (error) throw new Error(READ_ERROR);
  return count ?? 0;
}

function toClient(row: ClientRow, stats: OrderStats | undefined): AdminClient {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    email: row.email,
    tier: row.tier,
    points: row.total_points,
    source: row.source,
    channel: row.channel,
    createdAt: row.created_at,
    clientNumber: row.client_number ?? null,
    phoneVerified: Boolean(row.phone_verified_at),
    hasAccount: Boolean(row.user_id),
    optedIn: row.wa_marketing_opt_in === true,
    unsubscribed: Boolean(row.unsubscribed_at),
    validPhone: argentineMobile(row.phone) !== null,
    orders: stats?.orders ?? 0,
    spent: stats?.spent ?? 0,
    lastOrderAt: stats?.lastOrderAt ?? null,
  };
}

/**
 * Lista de clientes para el panel: 50 por página, con el total. Por fecha de alta pagina en la base; por nombre o con búsqueda
 * ordena los encabezados en memoria. Los pedidos se leen solo de los clientes de la página. Si una lectura falla lanza:
 * nunca devuelve una lista a medias. No enmascara nada: eso lo decide quien llama según el permiso.
 */
export async function listAdminClients(db: Db, params: ListParams = {}): Promise<AdminClientPage> {
  const filter = params.filter ?? "todos";
  const sort = params.sort ?? "nombre";
  const page = Math.max(1, Math.floor(params.page ?? 1));
  const q = (params.q ?? "").slice(0, MAX_QUERY_LENGTH).trim();
  const from = (page - 1) * CLIENTS_PER_PAGE;
  const numbered = await hasClientNumbers(db);
  const COLUMNS = numbered ? `${BASE_COLUMNS}${NUMBERED}` : BASE_COLUMNS;

  let rows: ClientRow[];
  let total: number;
  if (q || sort === "nombre") {
    const headers = await allHeaders(db, filter, numbered);
    const found = q ? headers.filter(matcher(q, params.searchPhone === true)) : headers;
    const ordered = [...found].sort(sort === "nombre" ? byName : byRecent);
    total = ordered.length;
    rows = await loadRows(db, ordered.slice(from, from + CLIENTS_PER_PAGE).map((h) => h.id), COLUMNS);
  } else {
    const ordered = filtered(db, COLUMNS, filter, { count: "exact" }).order("created_at", { ascending: false }).order("id");
    const res = await ordered.range(from, from + CLIENTS_PER_PAGE - 1);
    if (res.error) throw new Error(READ_ERROR);
    rows = (res.data ?? []) as unknown as ClientRow[];
    total = res.count ?? rows.length;
  }

  const [stats, anonymous] = await Promise.all([orderStats(db, rows.map((r) => r.id)), anonymousCount(db)]);
  return {
    clients: rows.map((r) => toClient(r, stats.get(r.id))),
    total,
    page,
    pageSize: CLIENTS_PER_PAGE,
    anonymous,
  };
}
