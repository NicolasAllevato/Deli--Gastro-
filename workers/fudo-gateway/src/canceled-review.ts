import { rest, type DbEnv } from "./db";
import { forwardLinkedStatuses, type AppNotifyEnv } from "./linked-status.ts";
import { listPublicResource, type FudoEnv } from "./fudo";
import { creditFudoSalePoints } from "./sales-points.ts";
import { logRun } from "./sales-sync.ts";
import { parseFudoSales, planSalesImport, type ExistingOrder, type FudoSale } from "./sales.ts";

/**
 * Revisión diaria de ventas anuladas en Fudo: la sync solo relee 48 h por `createdAt`, así que una venta cerrada (y con puntos)
 * que se anula días después quedaba como Finalizada. Acá se listan las anuladas de los últimos días y se pasan a «Cancelado»
 * las que la app ya tiene; la reversa de puntos es la de `creditFudoSalePoints` (idempotente).
 */

export const CANCELED_REVIEW_DAYS = 60;
const ID_BATCH = 80;
const REVIEWED_SALE_TYPES = ["DELIVERY", "TAKEAWAY"] as const;

const fudoDate = (d: Date): string => d.toISOString().slice(0, 19);
const chunk = <T,>(items: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

export interface CanceledReviewSummary {
  /** Anuladas que Fudo informó en la ventana. */
  seen: number;
  /** Pedidos que pasaron a «Cancelado» en esta corrida. */
  canceled: number;
  pointsReversed: number;
  /** Cancelaciones enviadas a la app por pedidos vinculados a una venta anulada (abiertos o ya «Finalizados»; la app ignora los ya cancelados). */
  appOrdersCanceled: number;
}

/** Fudo rechaza `eq.CANCELED` con 400: el filtro de estado solo acepta `in.(...)`. */
async function listCanceledSales(env: FudoEnv, now: Date): Promise<FudoSale[]> {
  const from = new Date(now.getTime() - CANCELED_REVIEW_DAYS * 86_400_000);
  const range = `filter[createdAt]=and(gte.${fudoDate(from)},lte.${fudoDate(now)})&filter[saleState]=in.(CANCELED)&sort=-createdAt`;
  const sales: FudoSale[] = [];
  for (const type of REVIEWED_SALE_TYPES) {
    sales.push(...parseFudoSales(await listPublicResource(env, "sales", `${range}&filter[saleType]=eq.${type}`)));
  }
  return sales;
}

export async function reviewCanceledSales(env: FudoEnv & DbEnv & AppNotifyEnv, now = new Date()): Promise<CanceledReviewSummary> {
  try {
    const sales = [...new Map((await listCanceledSales(env, now)).map((s) => [s.id, s])).values()];
    const existing: ExistingOrder[] = [];
    for (const ids of chunk(sales.map((s) => s.id), ID_BATCH)) {
      existing.push(...(await rest<ExistingOrder[]>(env, `orders?fudo_order_id=in.(${ids.join(",")})&channel=eq.fudo&select=id,fudo_order_id,channel,status,fudo_sale_state`)));
    }
    const known = new Set(existing.map((o) => o.fudo_order_id));
    // La anulada que la app nunca importó no se inserta: la revisión solo corrige lo que ya existe.
    const plan = planSalesImport({
      sales: sales.filter((s) => known.has(s.id)),
      itemsBySale: new Map(), productsByFudoId: new Map(), existing, clientsByFudoId: new Map(), clientsByPhone: new Map(), now: now.toISOString(),
    });
    for (const { id, ...patch } of plan.updates) {
      await rest(env, `orders?id=eq.${id}&channel=eq.fudo`, { method: "PATCH", headers: { prefer: "return=minimal" }, body: JSON.stringify(patch) });
    }
    // Pedidos de la app vinculados a una venta anulada: se cancelan por el camino del webhook (aviso, devoluciones). Un pedido ya
    // «Finalizados» también pasa a «Cancelado»: la app revierte los puntos ganados y deja el reembolso del pago como manual.
    const canceledByApp = await forwardLinkedStatuses(env, sales);
    const { reversed } = await creditFudoSalePoints(env, existing.map((o) => o.fudo_order_id));
    if (plan.updates.length || reversed) await logRun(env, "sales", 0, plan.updates.length, null);
    return { seen: sales.length, canceled: plan.updates.length, pointsReversed: reversed, appOrdersCanceled: canceledByApp };
  } catch (e) {
    await logRun(env, "sales", 0, 0, e instanceof Error ? e.message : String(e));
    throw e;
  }
}
