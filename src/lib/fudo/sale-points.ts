import { fudoSourceFromMethods, instantMs, type FudoSource } from "../../../workers/fudo-gateway/src/sales.ts";
import { pointsForLines, pointsForTotal, type TierRule } from "../orders.ts";

/**
 * Puntos por ventas cargadas directo en Fudo. Sin I/O: lo comparten el sync de ventas (Worker) y el webhook
 * ORDER-CLOSED (app). Regla del dueño: solo suman las compras de un cliente registrado con el teléfono verificado,
 * desde que lo verificó.
 */

export const earnPointsKey = (orderId: string) => `earn:${orderId}`;
export const earnReversalKey = (orderId: string) => `earn-reversa:${orderId}`;

/** Orígenes que no suman: sus clientes son de la plataforma de delivery, no del local. Un solo lugar para cambiarlo. */
export const POINTS_EXCLUDED_SOURCES: readonly FudoSource[] = ["pedidosya", "rappi", "morfy"];

export function tiersFromConfig(config: Record<string, unknown>): TierRule[] | undefined {
  const raw = config.niveles_lealtad;
  if (!Array.isArray(raw)) return undefined;
  const tiers = raw
    .map((n) => ({ nombre: String((n as TierRule).nombre), desde: Number((n as TierRule).desde) }))
    .filter((t) => t.nombre && Number.isFinite(t.desde));
  return tiers.length > 0 ? tiers : undefined;
}

export interface FudoPointsOrder {
  channel: string | null;
  status: string;
  total: number | string | null;
  created_at: string;
  fudo_source?: string | null;
  fudo_payment?: string | null;
}

export interface FudoPointsAccount {
  user_id: string | null;
  phone_verified_at?: string | null;
}

/** Origen de la venta: el guardado o, si falta, el que sale del medio de pago. null = no se puede saber. */
export function fudoOrderSource(order: Pick<FudoPointsOrder, "fudo_source" | "fudo_payment">): FudoSource | null {
  if (order.fudo_source) return order.fudo_source as FudoSource;
  const names = (order.fudo_payment ?? "").split("+").map((n) => n.trim()).filter(Boolean);
  return names.length > 0 ? fudoSourceFromMethods(names) : null;
}

/** Compuerta única: ¿esta venta de Fudo suma puntos a la cuenta a la que está vinculada? Ante la duda, no. */
export function fudoSalePointsEligible(order: FudoPointsOrder, account: FudoPointsAccount | null | undefined): boolean {
  if (order.channel !== "fudo" || order.status !== "Finalizados") return false;
  if (!(Number(order.total) > 0)) return false;
  if (!account?.user_id || !account.phone_verified_at) return false;
  const since = instantMs(account.phone_verified_at);
  const created = instantMs(order.created_at);
  if (!Number.isFinite(since) || !Number.isFinite(created) || created < since) return false;
  const source = fudoOrderSource(order);
  return source !== null && !POINTS_EXCLUDED_SOURCES.includes(source);
}

export interface FudoPointsLine {
  productId: string | null;
  price: number;
  qty: number;
  productRate: number | null;
  categoryRate: number | null;
}

/**
 * Puntos de una venta de Fudo: misma cuenta que el portal (`pointsForLines`) si hay platos mapeados; si no, la tasa global
 * sobre el total. Los descuentos no inflan: si los platos suman más que lo cobrado, los precios se achican en proporción,
 * y las líneas sin plato mapeado (envío, extras) no dan puntos. Nunca más que lo que daría el total pagado.
 */
export function fudoSalePoints(input: { total: number; lines: readonly FudoPointsLine[]; globalRate: number }): number {
  const total = Number(input.total);
  if (!(total > 0)) return 0;
  let points: number;
  if (!input.lines.some((l) => l.productId !== null)) points = pointsForTotal(total, input.globalRate);
  else {
    const gross = input.lines.reduce((sum, l) => sum + l.price * l.qty, 0);
    const ratio = gross > total ? total / gross : 1;
    points = pointsForLines(input.lines.map((l) => ({ price: l.price * ratio, qty: l.qty, productRate: l.productRate, categoryRate: l.categoryRate })));
  }
  return Number.isFinite(points) ? points : 0;
}

/** Constancia de una reversa topada por el saldo: ids y números, sin datos personales. */
export const reversalShortfallAuditDetail = (orderId: string, earned: number, deducted: number): string =>
  JSON.stringify({ orderId, ganado: earned, descontado: deducted, faltante: earned - deducted });

export const REVERSAL_SHORTFALL_ACTION = "puntos.reversa_incompleta";

/** Cuánto se puede descontar de verdad al revertir: lo ganado, sin pasar del saldo (el CHECK impide dejarlo negativo). */
export const reversalAmount = (earned: number, balance: number): number => Math.max(0, Math.min(earned, balance));
