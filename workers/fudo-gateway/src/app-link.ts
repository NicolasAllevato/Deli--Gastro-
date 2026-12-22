import { rest, UNCONFIRMED_SEND_ERROR, type DbEnv } from "./db.ts";
import { instantMs, phoneKey, type FudoSale } from "./sales.ts";

/**
 * Vínculo entre una venta de la API pública de Fudo y el pedido de la app que la creó por `POST /orders`.
 * Las dos APIs no comparten id (el de `/orders` no es el de la venta), así que se cruza por total, teléfono y hora.
 * Sin esto la importación insertaba la venta de nuevo como pedido `channel = 'fudo'` (duplicado, y puntos dos veces).
 */

/** Pedido `sent`: `fudo_synced_at` se guarda segundos después de que Fudo crea la venta. */
export const SENT_LINK_WINDOW_MS = 120_000;
/** Envío dudoso o sin confirmar: no hay hora de envío confirmada, se usa la del claim. */
export const UNCONFIRMED_LINK_WINDOW_MS = 10 * 60_000;
/** Un envío todavía «sin confirmar» tan reciente puede estar a segundos de pasar a `sent`: la venta espera en vez de importarse. */
export const UNCONFIRMED_HOLD_MS = 5 * 60_000;

const UNCERTAIN_ERROR_PREFIX = "Puede haberse creado en Fudo";

export type LinkKind = "sent" | "in_flight" | "uncertain";

export interface LinkCandidate {
  id: string;
  kind: LinkKind;
  totalCents: number;
  phoneKey: string | null;
  /** ms: `fudo_synced_at` (hora del envío si `sent`; hora del claim si no). */
  at: number;
}

export interface AppLinkPlan {
  links: Array<{ orderId: string; saleId: number }>;
  /** Ventas que esperan a que se resuelva un envío reciente: no se importan en esta corrida. */
  deferred: Set<number>;
}

const saleCents = (sale: FudoSale): number => Math.round(sale.total * 100);

interface Pair {
  sale: FudoSale;
  candidate: LinkCandidate;
  distance: number;
}

function pairsFor(sales: readonly FudoSale[], candidates: readonly LinkCandidate[], windowMs: number): Pair[] {
  const pairs: Pair[] = [];
  for (const sale of sales) {
    const key = phoneKey(sale.anon?.phone ?? sale.customer?.phone);
    if (!key) continue;
    const created = instantMs(sale.createdAt);
    for (const candidate of candidates) {
      const distance = Math.abs(created - candidate.at);
      if (candidate.phoneKey === key && candidate.totalCents === saleCents(sale) && distance <= windowMs) pairs.push({ sale, candidate, distance });
    }
  }
  return pairs;
}

/** Uno a uno: primero los pares más cercanos en hora; cada venta toma un pedido y cada pedido una venta. */
function assign(pairs: Pair[], takenSales: Set<number>, takenOrders: Set<string>): Array<{ orderId: string; saleId: number }> {
  const out: Array<{ orderId: string; saleId: number }> = [];
  for (const { sale, candidate } of [...pairs].sort((a, b) => a.distance - b.distance || a.sale.id - b.sale.id || a.candidate.id.localeCompare(b.candidate.id))) {
    if (takenSales.has(sale.id) || takenOrders.has(candidate.id)) continue;
    takenSales.add(sale.id);
    takenOrders.add(candidate.id);
    out.push({ orderId: candidate.id, saleId: sale.id });
  }
  return out;
}

/** Qué ventas DELIVERY nuevas son un pedido de la app (se vinculan) y cuáles esperan. Puro: sin I/O. */
export function planAppLinks(sales: readonly FudoSale[], candidates: readonly LinkCandidate[], nowMs: number): AppLinkPlan {
  const deliveries = sales.filter((s) => s.saleType === "DELIVERY");
  const takenSales = new Set<number>();
  const takenOrders = new Set<string>();

  const sent = assign(pairsFor(deliveries, candidates.filter((c) => c.kind === "sent"), SENT_LINK_WINDOW_MS), takenSales, takenOrders);

  const settled = (c: LinkCandidate): boolean => c.kind === "uncertain" || nowMs - c.at >= UNCONFIRMED_HOLD_MS;
  const unconfirmed = assign(
    pairsFor(deliveries.filter((s) => !takenSales.has(s.id)), candidates.filter((c) => c.kind !== "sent" && settled(c)), UNCONFIRMED_LINK_WINDOW_MS),
    takenSales,
    takenOrders,
  );

  const waiting = candidates.filter((c) => c.kind === "in_flight" && !settled(c));
  const deferred = new Set(pairsFor(deliveries.filter((s) => !takenSales.has(s.id)), waiting, UNCONFIRMED_LINK_WINDOW_MS).map((p) => p.sale.id));
  return { links: [...sent, ...unconfirmed], deferred };
}

interface CandidateRow {
  id: string;
  total: number | string;
  fudo_synced_at: string | null;
  fudo_error: string | null;
  clients: { phone: string | null } | null;
}

const SELECT = "id,total,fudo_synced_at,fudo_error,clients(phone)";
const CANDIDATE_LIMIT = 200;

function toCandidate(row: CandidateRow, kind: LinkKind): LinkCandidate | null {
  const ms = instantMs(row.fudo_synced_at);
  return Number.isNaN(ms) ? null : { id: row.id, kind, totalCents: Math.round(Number(row.total) * 100), phoneKey: phoneKey(row.clients?.phone), at: ms };
}

/**
 * Pedidos de la app que pueden ser la venta nueva (según los límites de hora de las ventas). Sin ventas DELIVERY no consulta.
 * La hora es `fudo_synced_at`: la del envío (`sent`) o la del claim (sin confirmar o dudoso); `updated_at` no sirve porque cambia con cualquier toque del tablero.
 */
export async function loadLinkCandidates(env: DbEnv, sales: readonly FudoSale[]): Promise<LinkCandidate[]> {
  const times = sales.filter((s) => s.saleType === "DELIVERY").map((s) => instantMs(s.createdAt)).filter(Number.isFinite);
  if (times.length === 0) return [];
  const [min, max] = [Math.min(...times), Math.max(...times)];
  const iso = (ms: number) => new Date(ms).toISOString();
  const range = (windowMs: number) => `fudo_synced_at=gte.${iso(min - windowMs)}&fudo_synced_at=lte.${iso(max + windowMs)}`;
  const base = "orders?channel=neq.fudo&fudo_linked_sale_id=is.null";

  // Primero los `skipped` y después los `sent`: si markSent confirma entre las dos consultas el pedido aparece en la segunda;
  // al revés podía no aparecer en ninguna y la venta se importaba duplicada.
  const unconfirmedRows = await rest<CandidateRow[]>(
    env,
    `${base}&fudo_sync_status=eq.skipped&status=neq.Cancelado&fudo_order_id=is.null&${range(UNCONFIRMED_LINK_WINDOW_MS)}&select=${SELECT}&limit=${CANDIDATE_LIMIT}`,
  );
  const sentRows = await rest<CandidateRow[]>(env, `${base}&fudo_sync_status=eq.sent&${range(SENT_LINK_WINDOW_MS)}&select=${SELECT}&limit=${CANDIDATE_LIMIT}`);

  const byId = new Map<string, LinkCandidate>();
  for (const row of unconfirmedRows) {
    const kind = row.fudo_error === UNCONFIRMED_SEND_ERROR ? "in_flight" : row.fudo_error?.startsWith(UNCERTAIN_ERROR_PREFIX) ? "uncertain" : null;
    const c = kind ? toCandidate(row, kind) : null;
    if (c) byId.set(c.id, c);
  }
  for (const row of sentRows) {
    const c = toCandidate(row, "sent");
    if (c) byId.set(c.id, c);
  }
  return [...byId.values()];
}

/**
 * Guarda el vínculo. La guarda `is.null` y el índice único cubren dos corridas pisadas: si falla, la venta sigue sin importarse
 * en esta corrida y la próxima la encuentra ya vinculada (o la reintenta).
 */
export async function saveAppLinks(env: DbEnv, links: AppLinkPlan["links"]): Promise<number> {
  let saved = 0;
  for (const { orderId, saleId } of links) {
    try {
      await rest(env, `orders?id=eq.${orderId}&fudo_linked_sale_id=is.null`, {
        method: "PATCH",
        headers: { prefer: "return=minimal" },
        body: JSON.stringify({ fudo_linked_sale_id: saleId }),
      });
      saved++;
    } catch (e) {
      console.error("[sales-sync] vincular venta", saleId, e instanceof Error ? e.message : e);
    }
  }
  return saved;
}
