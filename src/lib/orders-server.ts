import { uncreatedRefundKey } from "@/lib/credit-server";
import { createAdminClient } from "@/utils/db/admin";
import type { OrderChannel, OrderStatus } from "@/types/database";
import { pointsForTotal, tierForPoints } from "@/lib/orders";
import { earnPointsKey, earnReversalKey, fudoSalePoints, fudoSalePointsEligible, reversalAmount, reversalShortfallAuditDetail, REVERSAL_SHORTFALL_ACTION, tiersFromConfig, type FudoPointsLine, type FudoPointsOrder } from "@/lib/fudo/sale-points";
import { REFUND_PREFIX } from "@/lib/rewards";
import { parseFulfillment, type Fulfillment } from "@/lib/fulfillment";
import { cleanMapLabel } from "@/lib/address-confidence";

type Db = ReturnType<typeof createAdminClient>;

/** Pedido con los datos del cliente ya resueltos (lo que consumen tablero, mapa y repartidor). */
export interface EnrichedOrder {
  id: string;
  client_id: string | null;
  client_name: string;
  client_phone: string | null;
  status: OrderStatus;
  items_desc: string;
  total: number;
  delivery_fee: number;
  /** Descuento de la venta de Fudo en pesos (migración 0050); el `total` ya lo trae aplicado. */
  discount: number;
  discount_label: string | null;
  delivery_address: string | null;
  delivery_lat: number | null;
  delivery_lng: number | null;
  /** Ubicación confirmada por el mapa (migración 0044). `false` = la eligió el cliente entre candidatos; null = no se sabe, sin aviso. */
  address_verified: boolean | null;
  /** Lugar que encontró el mapa cuando `address_verified` es false (texto plano, hasta 200 caracteres). */
  address_map_label: string | null;
  /** Envío o retiro en el local (migración 0028). Un retiro no va a repartidores ni al mapa. */
  fulfillment: Fulfillment;
  /** Pedido programado (migración 0036): hora pedida, ISO UTC. null/ausente = lo antes posible. */
  scheduled_for?: string | null;
  payment_method: string | null;
  notes: string | null;
  courier_name: string | null;
  /** Usuario del repartidor: lo que autoriza; `courier_name` es solo para mostrar. */
  courier_user_id: string | null;
  channel: OrderChannel;
  /** Tipo de venta en Fudo (solo pedidos con channel = 'fudo'). */
  fudo_sale_type: string | null;
  /** Canal de Fudo: pedidosya, rappi, morfy o local. */
  fudo_source: string | null;
  /** Medio de pago tal como figura en Fudo. */
  fudo_payment: string | null;
  accepted_at: string | null;
  ready_at: string | null;
  picked_up_at: string | null;
  delivered_at: string | null;
  /** Dónde estaba el repartidor al marcar entregado. */
  delivered_lat: number | null;
  delivered_lng: number | null;
  created_at: string;
  updated_at: string;
}

interface RawOrder {
  id: string;
  client_id: string | null;
  status: OrderStatus;
  items_desc: string;
  total: number;
  delivery_fee?: number | null;
  discount?: number | null;
  discount_label?: string | null;
  delivery_address?: string | null;
  delivery_lat?: number | null;
  delivery_lng?: number | null;
  address_verified?: boolean | number | null;
  address_map_label?: string | null;
  fulfillment?: string | null;
  scheduled_for?: string | null;
  payment_method?: string | null;
  notes?: string | null;
  courier_name?: string | null;
  courier_user_id?: string | null;
  channel?: OrderChannel | null;
  fudo_sale_type?: string | null;
  fudo_source?: string | null;
  fudo_payment?: string | null;
  customer_name?: string | null;
  accepted_at?: string | null;
  ready_at?: string | null;
  picked_up_at?: string | null;
  delivered_at?: string | null;
  delivered_lat?: number | null;
  delivered_lng?: number | null;
  created_at: string;
  updated_at?: string;
}

export async function readConfig(db: Db): Promise<Record<string, unknown>> {
  const { data } = await db.from("global_config").select("key, value");
  return Object.fromEntries((data ?? []).map((r) => [r.key, r.value]));
}

export function numberConfig(config: Record<string, unknown>, key: string, fallback: number): number {
  const value = Number(config[key]);
  return Number.isFinite(value) ? value : fallback;
}

export async function enrichOrders(db: Db, orders: RawOrder[]): Promise<EnrichedOrder[]> {
  const ids = [...new Set(orders.map((o) => o.client_id).filter((id): id is string => Boolean(id)))];
  const clientsById = new Map<string, { name: string; phone: string | null; anonymous: boolean }>();
  if (ids.length > 0) {
    const { data } = await db.from("clients").select("id, name, phone, is_anonymous").in("id", ids);
    for (const c of data ?? []) clientsById.set(c.id, { name: c.name, phone: c.phone, anonymous: Boolean(c.is_anonymous) });
  }

  return orders.map((o) => {
    const client = o.client_id ? clientsById.get(o.client_id) : undefined;
    return {
      id: o.id,
      client_id: o.client_id,
      // El cliente anónimo es genérico («Sin nombre · Delivery»): el nombre que informó Fudo es más específico.
      // Sin cliente vinculado, ese nombre va antes que «Mostrador».
      client_name: (client?.anonymous ? o.customer_name?.trim() || undefined : undefined) ?? client?.name ?? o.customer_name?.trim() ?? "Mostrador",
      client_phone: client?.phone ?? null,
      status: o.status,
      items_desc: o.items_desc,
      total: Number(o.total),
      delivery_fee: Number(o.delivery_fee ?? 0),
      discount: Number(o.discount ?? 0),
      discount_label: o.discount_label ?? null,
      delivery_address: o.delivery_address ?? null,
      delivery_lat: o.delivery_lat ?? null,
      delivery_lng: o.delivery_lng ?? null,
      address_verified: o.address_verified == null ? null : Boolean(o.address_verified),
      address_map_label: o.address_map_label ? cleanMapLabel(o.address_map_label) || null : null,
      fulfillment: parseFulfillment(o.fulfillment),
      scheduled_for: o.scheduled_for ?? null,
      payment_method: o.payment_method ?? null,
      notes: o.notes ?? null,
      courier_name: o.courier_name ?? null,
      courier_user_id: o.courier_user_id ?? null,
      channel: o.channel ?? "web",
      fudo_sale_type: o.fudo_sale_type ?? null,
      fudo_source: o.fudo_source ?? null,
      fudo_payment: o.fudo_payment ?? null,
      accepted_at: o.accepted_at ?? null,
      ready_at: o.ready_at ?? null,
      picked_up_at: o.picked_up_at ?? null,
      delivered_at: o.delivered_at ?? null,
      delivered_lat: o.delivered_lat ?? null,
      delivered_lng: o.delivered_lng ?? null,
      created_at: o.created_at,
      updated_at: o.updated_at ?? o.created_at,
    };
  });
}

export async function listOrders(
  db: Db,
  opts: { statuses?: readonly OrderStatus[]; excludeCancelled?: boolean; limit?: number } = {},
): Promise<EnrichedOrder[]> {
  let query = db.from("orders").select("*");
  if (opts.excludeCancelled) query = query.neq("status", "Cancelado");
  if (opts.statuses) query = query.in("status", [...opts.statuses]);
  const { data } = await query.order("created_at", { ascending: false }).limit(opts.limit ?? 100);
  return enrichOrders(db, (data ?? []) as unknown as RawOrder[]);
}

/** Cuántos finalizados recientes trae el tablero (los pedidos en curso no tienen tope). */
export const BOARD_FINISHED_LIMIT = 100;

/**
 * Pedidos del tablero: TODOS los que siguen en curso (un programado para dentro de varios días no puede desaparecer por antigüedad)
 * más los últimos finalizados. Los cancelados no entran.
 */
export async function listBoardOrders(db: Db): Promise<EnrichedOrder[]> {
  const [active, finished] = await Promise.all([
    db.from("orders").select("*").in("status", ["Recibidos", "En Preparación", "En Camino"]).order("created_at", { ascending: false }),
    db.from("orders").select("*").eq("status", "Finalizados").order("created_at", { ascending: false }).limit(BOARD_FINISHED_LIMIT),
  ]);
  const rows = [...(active.data ?? []), ...(finished.data ?? [])] as unknown as RawOrder[];
  rows.sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
  return enrichOrders(db, rows);
}

/** Una página del historial (más nuevo primero), filtrada por estado en la base, con el total para paginar. */
export async function listOrdersPage(
  db: Db,
  opts: { status?: OrderStatus; page: number; pageSize: number },
): Promise<{ orders: EnrichedOrder[]; total: number }> {
  const from = Math.max(0, opts.page - 1) * opts.pageSize;
  let query = db.from("orders").select("*", { count: "exact" });
  if (opts.status) query = query.eq("status", opts.status);
  const { data, count } = await query.order("created_at", { ascending: false }).range(from, from + opts.pageSize - 1);
  return { orders: await enrichOrders(db, (data ?? []) as unknown as RawOrder[]), total: count ?? 0 };
}

export async function getClientByUserId(db: Db, userId: string) {
  const { data } = await db
    .from("clients")
    .select("id, name, phone, address, address_street, address_number, address_floor, address_between, address_locality, address_notes, address_lat, address_lng, preferred_payment, total_points, tier")
    .eq("user_id", userId)
    .maybeSingle();
  return data;
}

export async function getClientById(db: Db, clientId: string) {
  const { data } = await db.from("clients").select("id, total_points").eq("id", clientId).maybeSingle();
  return data;
}

/** Claves de los asientos de puntos de un pedido: repetir una no mueve el saldo dos veces. */
export const orderPointsKey = (orderId: string) => `orden:${orderId}:puntos`;
export const orderPointsRefundKey = (orderId: string) => `orden:${orderId}:puntos:devolucion`;
export { earnPointsKey };

export type PointsWrite = "ok" | "duplicate" | "insufficient" | "error";

interface PointsInput {
  clientId: string;
  /** Positivo acredita, negativo debita. */
  delta: number;
  description: string;
  orderId?: string | null;
  /** Con clave, repetir el asiento no hace nada (`duplicate`). */
  idempotencyKey?: string | null;
}

/** Recalcula el nivel a partir del saldo ya guardado. */
async function syncTier(db: Db, clientId: string): Promise<number> {
  const { data: client } = await db.from("clients").select("total_points").eq("id", clientId).maybeSingle();
  if (!client) return 0;
  const tier = tierForPoints(client.total_points, tiersFromConfig(await readConfig(db)));
  await db.from("clients").update({ tier }).eq("id", clientId);
  return client.total_points;
}

/**
 * Asienta un movimiento de puntos en un solo INSERT. El saldo (`clients.total_points`) lo mueve el trigger de la base y
 * su CHECK (>= 0) rechaza el asiento si lo deja negativo: dos canjes simultáneos no pueden gastar el mismo saldo.
 * El modo demo replica el trigger en `executePlan`. Después se recalcula el nivel con el saldo releído.
 */
export async function writePoints(db: Db, input: PointsInput): Promise<PointsWrite> {
  if (!Number.isFinite(input.delta) || input.delta === 0) return "error";
  const row = {
    client_id: input.clientId,
    order_id: input.orderId ?? null,
    delta: input.delta,
    description: input.description,
    ...(input.idempotencyKey ? { idempotency_key: input.idempotencyKey } : {}),
  };
  const { data, error } = input.idempotencyKey
    ? await db.from("points_ledger").upsert(row, { onConflict: "idempotency_key", ignoreDuplicates: true }).select()
    : await db.from("points_ledger").insert(row).select();
  if (error) {
    if (/CHECK constraint/i.test(error.message)) return "insufficient";
    console.error("[orders-server] asiento de puntos", error.message.slice(0, 200));
    return "error";
  }
  if ((data ?? []).length === 0) return "duplicate";
  await syncTier(db, input.clientId);
  return "ok";
}

/** Liga el débito del canje con el pedido recién creado (el débito se hace antes de que el pedido exista). */
export async function linkPointsToOrder(db: Db, orderId: string): Promise<void> {
  await db
    .from("points_ledger")
    .update({ order_id: orderId } as never)
    .eq("idempotency_key", orderPointsKey(orderId))
    .is("order_id", null);
}

/** Igual que `creditRefundedForOrder`, para los puntos del canje. */
export async function pointsRefundedForOrder(db: Db, orderId: string): Promise<boolean> {
  const { data: debit, error } = await db.from("points_ledger").select("id").eq("idempotency_key", orderPointsKey(orderId)).maybeSingle();
  if (error || !debit) return true;
  const { data, error: refundError } = await db
    .from("points_ledger").select("id").in("idempotency_key", [orderPointsRefundKey(orderId), uncreatedRefundKey(debit.id)]);
  return Boolean(refundError) || (data ?? []).length > 0;
}

/** Igual que `undoCreditDebit`, para los puntos del canje de un pedido que nunca se creó. */
export async function undoPointsDebit(db: Db, orderId: string): Promise<void> {
  const key = orderPointsKey(orderId);
  const { data: debit } = await db.from("points_ledger").select("id, client_id, delta").eq("idempotency_key", key).maybeSingle();
  if (!debit || debit.delta >= 0) return;
  const written = await writePoints(db, {
    clientId: debit.client_id,
    delta: -debit.delta,
    description: `${REFUND_PREFIX}pedido no creado`,
    idempotencyKey: uncreatedRefundKey(debit.id),
  });
  if (written !== "ok" && written !== "duplicate") return;
  await db.from("points_ledger").update({ idempotency_key: `${key}:anulado:${debit.id}` } as never).eq("id", debit.id).eq("idempotency_key", key);
}

/**
 * Suma al saldo del cliente (puede ser negativo para canjes) y devuelve el saldo resultante. Un débito que
 * no alcanza se rechaza sin mover nada (devuelve el saldo actual). Quien necesita saber el resultado usa `writePoints`.
 */
export async function applyPointsDelta(
  db: Db,
  clientId: string,
  delta: number,
  description: string,
  orderId: string | null,
): Promise<number> {
  const { data: client } = await db.from("clients").select("total_points").eq("id", clientId).maybeSingle();
  if (!client) return 0;
  await writePoints(db, { clientId, delta, description, orderId });
  const { data: after } = await db.from("clients").select("total_points").eq("id", clientId).maybeSingle();
  return after?.total_points ?? client.total_points;
}

/** Acredita los puntos de un pedido entregado. Idempotente por `order_id` y por la clave `earn:<id>` (llamadas simultáneas). */
export async function awardPointsForOrder(db: Db, order: Pick<EnrichedOrder, "id" | "client_id" | "total" | "items_desc"> & { points_earned?: number | null }) {
  if (!order.client_id) return 0;

  // Solo cuentan las filas que suman: un canje descontado al crear el pedido también lleva `order_id`.
  // Se conserva por las acreditaciones viejas, que no tienen clave.
  const { data: existing } = await db
    .from("points_ledger")
    .select("id")
    .eq("order_id", order.id)
    .gt("delta", 0)
    .limit(1);
  if ((existing ?? []).length > 0) return 0;

  // Con detalle de platos los puntos ya se fijaron al crear el pedido; sin él (pedido de mostrador
  // o anterior a los puntos por plato) rige la tasa global de la configuración.
  const points =
    typeof order.points_earned === "number"
      ? order.points_earned
      : pointsForTotal(order.total, numberConfig(await readConfig(db), "puntos_por_100", 0.5));
  if (points <= 0) return 0;

  const written = await writePoints(db, {
    clientId: order.client_id,
    delta: points,
    description: `Pedido ${order.items_desc}`,
    orderId: order.id,
    idempotencyKey: earnPointsKey(order.id),
  });
  return written === "ok" ? points : 0;
}

/**
 * Devuelve los puntos canjeados en un pedido que se canceló. Idempotente: descuenta lo ya devuelto y la devolución
 * lleva clave única, así dos cancelaciones simultáneas (cliente y admin) no acreditan dos veces.
 */
export async function refundRedeemedPoints(db: Db, orderId: string): Promise<number> {
  const { data } = await db
    .from("points_ledger")
    .select("client_id, delta, description")
    .eq("order_id", orderId);
  const rows = [...(data ?? [])];
  // El débito se asienta antes que el pedido: si no llegó a ligarse, se lo encuentra por su clave.
  if (!rows.some((r) => r.delta < 0)) {
    const { data: debit } = await db
      .from("points_ledger")
      .select("client_id, delta, description")
      .eq("idempotency_key", orderPointsKey(orderId))
      .maybeSingle();
    if (debit) rows.push(debit);
  }

  const spent = rows.filter((r) => r.delta < 0).reduce((sum, r) => sum - r.delta, 0);
  const refunded = rows
    .filter((r) => r.delta > 0 && String(r.description).startsWith(REFUND_PREFIX))
    .reduce((sum, r) => sum + r.delta, 0);
  const owed = spent - refunded;
  const clientId = rows.find((r) => r.delta < 0)?.client_id;
  if (owed <= 0 || !clientId) return 0;

  const written = await writePoints(db, {
    clientId,
    delta: owed,
    description: `${REFUND_PREFIX}pedido cancelado`,
    orderId,
    idempotencyKey: orderPointsRefundKey(orderId),
  });
  return written === "ok" ? owed : 0;
}

/** Platos de un pedido de Fudo con sus tasas de puntos (producto y categoría), para `fudoSalePoints`. */
async function fudoPointsLines(db: Db, orderId: string): Promise<FudoPointsLine[]> {
  const { data: items } = await db.from("order_items").select("product_id, qty, unit_price").eq("order_id", orderId);
  const productIds = [...new Set((items ?? []).flatMap((i) => (i.product_id ? [i.product_id] : [])))];
  const { data: products } = productIds.length ? await db.from("products").select("id, category_id, points_per_100").in("id", productIds) : { data: [] };
  const categoryIds = [...new Set((products ?? []).flatMap((p) => (p.category_id ? [p.category_id] : [])))];
  const { data: categories } = categoryIds.length ? await db.from("categories").select("id, points_per_100").in("id", categoryIds) : { data: [] };
  const productById = new Map((products ?? []).map((p) => [p.id, p]));
  const categoryRate = new Map((categories ?? []).map((c) => [c.id, c.points_per_100 === null ? null : Number(c.points_per_100)]));
  return (items ?? []).map((i) => {
    const product = i.product_id ? productById.get(i.product_id) : undefined;
    return {
      productId: i.product_id,
      price: Number(i.unit_price),
      qty: Number(i.qty),
      productRate: product && product.points_per_100 !== null ? Number(product.points_per_100) : null,
      categoryRate: (product?.category_id && categoryRate.get(product.category_id)) || null,
    };
  });
}

/**
 * Acredita los puntos de una venta cargada en Fudo (channel 'fudo'): solo si es de una cuenta registrada con el teléfono
 * verificado y de después de la verificación (ver `fudoSalePointsEligible`). Misma clave `earn:<id>` que el sync de ventas:
 * lo que acredite uno no lo repite el otro.
 */
export async function awardPointsForFudoSale(
  db: Db,
  order: Pick<EnrichedOrder, "id" | "client_id" | "total" | "items_desc"> & Omit<FudoPointsOrder, "total">,
): Promise<number> {
  if (!order.client_id) return 0;
  const { data: account, error } = await db.from("clients").select("user_id, phone_verified_at").eq("id", order.client_id).maybeSingle();
  if (error || !fudoSalePointsEligible(order, account)) return 0;

  const { data: existing } = await db.from("points_ledger").select("id").eq("order_id", order.id).gt("delta", 0).limit(1);
  if ((existing ?? []).length > 0) return 0;

  const config = await readConfig(db);
  const points = fudoSalePoints({ total: Number(order.total), lines: await fudoPointsLines(db, order.id), globalRate: numberConfig(config, "puntos_por_100", 0.5) });
  if (!(points > 0) || !Number.isFinite(points)) return 0;
  const written = await writePoints(db, { clientId: order.client_id, delta: points, description: `Pedido ${order.items_desc}`, orderId: order.id, idempotencyKey: earnPointsKey(order.id) });
  return written === "ok" ? points : 0;
}

/** Mejor esfuerzo: deja constancia en audit_log de una reversa que el saldo no alcanzó a cubrir (ids y números, sin datos personales). */
async function recordReversalShortfall(orderId: string, earned: number, deducted: number): Promise<void> {
  try {
    const { dataFor, systemActor } = await import("@/lib/data");
    await (await dataFor(systemActor("reversa de puntos de Fudo"))).audit.record({
      actorId: null,
      actorEmail: null,
      action: REVERSAL_SHORTFALL_ACTION,
      detail: JSON.parse(reversalShortfallAuditDetail(orderId, earned, deducted)),
    });
  } catch (e: unknown) {
    console.error("[orders-server] constancia de reversa incompleta", e instanceof Error ? e.message.slice(0, 200) : "error");
  }
}

/**
 * Revierte los puntos ganados por un pedido que pasó a Cancelado: un asiento negativo único (`earn-reversa:<id>`) por lo
 * ganado, sin pasar del saldo actual (el CHECK impide dejarlo negativo). Devuelve lo descontado; 0 si no había nada que revertir.
 */
export async function reverseEarnedPoints(db: Db, orderId: string): Promise<number> {
  const { data: earned } = await db.from("points_ledger").select("client_id, delta").eq("idempotency_key", earnPointsKey(orderId)).maybeSingle();
  if (!earned || earned.delta <= 0) return 0;
  const { data: client } = await db.from("clients").select("total_points").eq("id", earned.client_id).maybeSingle();
  const amount = reversalAmount(earned.delta, client?.total_points ?? 0);
  if (amount <= 0) {
    await recordReversalShortfall(orderId, earned.delta, 0);
    return 0;
  }
  const written = await writePoints(db, {
    clientId: earned.client_id,
    delta: -amount,
    description: "Reversa: pedido anulado",
    orderId,
    idempotencyKey: earnReversalKey(orderId),
  });
  if (written !== "ok") return 0;
  if (amount < earned.delta) await recordReversalShortfall(orderId, earned.delta, amount);
  return amount;
}
