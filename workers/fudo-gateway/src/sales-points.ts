import { rest, type DbEnv } from "./db";
import { tierForPoints } from "../../../src/lib/orders.ts";
import {
  earnPointsKey,
  earnReversalKey,
  fudoSalePoints,
  fudoSalePointsEligible,
  reversalAmount,
  reversalShortfallAuditDetail,
  REVERSAL_SHORTFALL_ACTION,
  tiersFromConfig,
  type FudoPointsAccount,
  type FudoPointsLine,
  type FudoPointsOrder,
} from "../../../src/lib/fudo/sale-points.ts";

/**
 * Puntos de las ventas de Fudo importadas (channel 'fudo'): acredita las Finalizados de una cuenta verificada y revierte las que
 * pasaron a Cancelado. Corre al final de cada sync sobre las ventas de la ventana: es idempotente (clave única por pedido), así que
 * la corrida siguiente reintenta lo que falló. Reglas y compuerta: src/lib/fudo/sale-points.ts.
 */

const ID_BATCH = 80;
/** Tope de asientos por corrida: cada uno son varias escrituras (subrequests del Worker). Lo que sobra sigue en la próxima. */
export const MAX_POINT_WRITES_PER_RUN = 40;
const DEFAULT_GLOBAL_RATE = 0.5;
const STATUSES = encodeURIComponent('"Finalizados","Cancelado"');

const chunk = <T,>(items: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Solo la falta de la columna de la migración 0046: cualquier otro error NO significa «no hay cuentas verificadas». */
export function isMissingVerifiedSchema(error: unknown): boolean {
  const message = messageOf(error);
  return /phone_verified_at/i.test(message) && /(no such column|columna desconocida|unknown column|42703|does not exist)/i.test(message);
}

export interface VerifiedAccount {
  id: string;
  phone: string | null;
  phone_digits: string | null;
  phone_verified_at: string;
}

/** Cuentas con teléfono verificado. Sin la migración 0046 no hay ninguna; otro error se propaga. */
export async function loadVerifiedAccounts(env: DbEnv): Promise<VerifiedAccount[]> {
  try {
    return await rest<VerifiedAccount[]>(env, "clients?phone_verified_at=not.is.null&user_id=not.is.null&select=id,phone,phone_digits,phone_verified_at");
  } catch (e: unknown) {
    if (isMissingVerifiedSchema(e)) return [];
    throw e;
  }
}

interface SaleOrder extends FudoPointsOrder {
  id: string;
  fudo_order_id: number;
  client_id: string;
  items_desc: string;
}

interface LedgerRow {
  client_id: string;
  order_id: string;
  delta: number;
  idempotency_key: string | null;
}

export interface PointsRunSummary {
  awarded: number;
  reversed: number;
}

async function readByIds<T>(env: DbEnv, table: string, column: string, ids: string[], select: string, extra = ""): Promise<T[]> {
  const out: T[] = [];
  for (const batch of chunk(ids, ID_BATCH)) {
    out.push(...(await rest<T[]>(env, `${table}?${column}=in.(${batch.map(encodeURIComponent).join(",")})${extra}&select=${select}`)));
  }
  return out;
}

async function loadSaleOrders(env: DbEnv, fudoOrderIds: number[]): Promise<SaleOrder[]> {
  const out: SaleOrder[] = [];
  for (const ids of chunk(fudoOrderIds, ID_BATCH)) {
    out.push(
      ...(await rest<SaleOrder[]>(
        env,
        `orders?fudo_order_id=in.(${ids.join(",")})&channel=eq.fudo&status=in.(${STATUSES})&client_id=not.is.null&select=id,fudo_order_id,client_id,channel,status,total,created_at,fudo_source,fudo_payment,items_desc`,
      )),
    );
  }
  return out;
}

async function accountsOf(env: DbEnv, clientIds: string[]): Promise<Map<string, FudoPointsAccount>> {
  try {
    const rows = await readByIds<{ id: string; user_id: string | null; phone_verified_at: string | null }>(env, "clients", "id", clientIds, "id,user_id,phone_verified_at");
    return new Map(rows.map((r) => [r.id, r]));
  } catch (e: unknown) {
    if (isMissingVerifiedSchema(e)) return new Map();
    throw e;
  }
}

async function linesFor(env: DbEnv, orderIds: string[]): Promise<Map<string, FudoPointsLine[]>> {
  const items = await readByIds<{ order_id: string; product_id: string | null; qty: number; unit_price: number | string }>(env, "order_items", "order_id", orderIds, "order_id,product_id,qty,unit_price");
  const productIds = [...new Set(items.flatMap((i) => (i.product_id ? [i.product_id] : [])))];
  const products = await readByIds<{ id: string; category_id: string | null; points_per_100: number | null }>(env, "products", "id", productIds, "id,category_id,points_per_100");
  const categoryIds = [...new Set(products.flatMap((p) => (p.category_id ? [p.category_id] : [])))];
  const categories = await readByIds<{ id: string; points_per_100: number | null }>(env, "categories", "id", categoryIds, "id,points_per_100");
  const productById = new Map(products.map((p) => [p.id, p]));
  const categoryRate = new Map(categories.map((c) => [c.id, c.points_per_100 === null ? null : Number(c.points_per_100)]));
  const byOrder = new Map<string, FudoPointsLine[]>();
  for (const i of items) {
    const product = i.product_id ? productById.get(i.product_id) : undefined;
    const line: FudoPointsLine = {
      productId: i.product_id,
      price: Number(i.unit_price),
      qty: Number(i.qty),
      productRate: product && product.points_per_100 !== null ? Number(product.points_per_100) : null,
      categoryRate: (product?.category_id && categoryRate.get(product.category_id)) || null,
    };
    byOrder.set(i.order_id, [...(byOrder.get(i.order_id) ?? []), line]);
  }
  return byOrder;
}

/** Inserta un asiento. `false` si la clave ya existía (repetir no suma dos veces); `"insufficient"` si el CHECK del saldo lo frenó. */
async function writeLedger(
  env: DbEnv,
  row: { client_id: string; order_id: string; delta: number; description: string; idempotency_key: string },
): Promise<boolean | "insufficient"> {
  try {
    await rest(env, "points_ledger", { method: "POST", headers: { prefer: "return=minimal" }, body: JSON.stringify(row) });
    return true;
  } catch (e: unknown) {
    const message = messageOf(e);
    if (/UNIQUE constraint|duplicate key/i.test(message)) return false;
    if (/CHECK constraint/i.test(message)) return "insufficient";
    throw e;
  }
}

/** El trigger del ledger no recalcula el nivel: se hace acá con el saldo ya guardado y los niveles de la configuración. */
async function syncTier(env: DbEnv, clientId: string, tiers: ReturnType<typeof tiersFromConfig>): Promise<void> {
  const [client] = await rest<Array<{ total_points: number }>>(env, `clients?id=eq.${encodeURIComponent(clientId)}&select=total_points`);
  if (!client) return;
  await rest(env, `clients?id=eq.${encodeURIComponent(clientId)}`, {
    method: "PATCH",
    headers: { prefer: "return=minimal" },
    body: JSON.stringify({ tier: tierForPoints(client.total_points, tiers) }),
  });
}

async function readSettings(env: DbEnv): Promise<{ globalRate: number; tiers: ReturnType<typeof tiersFromConfig> }> {
  const rows = await rest<Array<{ key: string; value: unknown }>>(env, "global_config?key=in.(puntos_por_100,niveles_lealtad)&select=key,value");
  const config = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const rate = Number(config.puntos_por_100);
  return { globalRate: Number.isFinite(rate) ? rate : DEFAULT_GLOBAL_RATE, tiers: tiersFromConfig(config) };
}

/** Mejor esfuerzo: que el local vea la reversa que no alcanzó el saldo. Si falla no frena el sync. */
async function recordShortfall(env: DbEnv, orderId: string, earned: number, deducted: number, dedupe = false): Promise<void> {
  try {
    const detail = reversalShortfallAuditDetail(orderId, earned, deducted);
    // Sin asiento de reversa no hay clave que frene el reintento: la constancia no se repite en cada corrida.
    if (dedupe && (await env.DB.prepare("SELECT id FROM audit_log WHERE action = ? AND detail = ? LIMIT 1").bind(REVERSAL_SHORTFALL_ACTION, detail).first())) return;
    await env.DB.prepare("INSERT INTO audit_log (id, actor_id, actor_email, action, detail) VALUES (?, NULL, NULL, ?, ?)").bind(crypto.randomUUID(), REVERSAL_SHORTFALL_ACTION, detail).run();
  } catch (e: unknown) {
    console.error("[sales-points] constancia de reversa incompleta", messageOf(e).slice(0, 200));
  }
}

/**
 * Acredita y revierte puntos de las ventas de Fudo dadas (ids de Fudo). Reversa primero (libera saldo), después acreditaciones.
 * Una venta ya acreditada (por esta vía o por una acreditación vieja con `order_id`) no vuelve a sumar.
 */
export async function creditFudoSalePoints(env: DbEnv, fudoOrderIds: number[], maxWrites = MAX_POINT_WRITES_PER_RUN): Promise<PointsRunSummary> {
  const summary: PointsRunSummary = { awarded: 0, reversed: 0 };
  const orders = await loadSaleOrders(env, [...new Set(fudoOrderIds)]);
  if (orders.length === 0) return summary;

  const ledger = await readByIds<LedgerRow>(env, "points_ledger", "order_id", orders.map((o) => o.id), "client_id,order_id,delta,idempotency_key");
  const rowsByOrder = new Map<string, LedgerRow[]>();
  for (const r of ledger) rowsByOrder.set(r.order_id, [...(rowsByOrder.get(r.order_id) ?? []), r]);
  const hasKey = (orderId: string, key: string) => (rowsByOrder.get(orderId) ?? []).some((r) => r.idempotency_key === key);

  const toReverse = orders.filter((o) => o.status === "Cancelado" && hasKey(o.id, earnPointsKey(o.id)) && !hasKey(o.id, earnReversalKey(o.id)));
  const toAward = orders.filter((o) => o.status === "Finalizados" && !(rowsByOrder.get(o.id) ?? []).some((r) => r.delta > 0));
  if (toReverse.length === 0 && toAward.length === 0) return summary;

  const { globalRate, tiers } = await readSettings(env);
  let writes = 0;

  for (const order of toReverse) {
    if (writes >= maxWrites) return summary;
    const earned = (rowsByOrder.get(order.id) ?? []).find((r) => r.idempotency_key === earnPointsKey(order.id));
    if (!earned) continue;
    const [client] = await rest<Array<{ total_points: number }>>(env, `clients?id=eq.${encodeURIComponent(earned.client_id)}&select=total_points`);
    const amount = reversalAmount(Number(earned.delta), Number(client?.total_points ?? 0));
    if (amount <= 0) {
      await recordShortfall(env, order.id, Number(earned.delta), 0, true);
      continue;
    }
    writes++;
    const written = await writeLedger(env, {
      client_id: earned.client_id,
      order_id: order.id,
      delta: -amount,
      description: `Reversa: venta anulada en Fudo (#${order.fudo_order_id})`,
      idempotency_key: earnReversalKey(order.id),
    });
    if (written !== true) continue;
    await syncTier(env, earned.client_id, tiers);
    summary.reversed++;
    if (amount < Number(earned.delta)) await recordShortfall(env, order.id, Number(earned.delta), amount);
  }

  const accounts = toAward.length > 0 ? await accountsOf(env, [...new Set(toAward.map((o) => o.client_id))]) : new Map<string, FudoPointsAccount>();
  const eligible = toAward.filter((o) => fudoSalePointsEligible(o, accounts.get(o.client_id)));
  const lines = eligible.length > 0 ? await linesFor(env, eligible.map((o) => o.id)) : new Map<string, FudoPointsLine[]>();

  for (const order of eligible) {
    if (writes >= maxWrites) break;
    const points = fudoSalePoints({ total: Number(order.total), lines: lines.get(order.id) ?? [], globalRate });
    if (!(points > 0) || !Number.isFinite(points)) continue;
    writes++;
    const written = await writeLedger(env, {
      client_id: order.client_id,
      order_id: order.id,
      delta: points,
      description: `Pedido ${order.items_desc}`.slice(0, 200),
      idempotency_key: earnPointsKey(order.id),
    });
    if (written !== true) continue;
    await syncTier(env, order.client_id, tiers);
    summary.awarded++;
  }
  return summary;
}
