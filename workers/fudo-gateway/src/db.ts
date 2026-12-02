import type { FudoMaps, OptionForFudo, OrderForFudo } from "./payload";
import type { SqlDatabase } from "../../../src/lib/data/sql.ts";
import { restD1 } from "./d1-rest.ts";
import { isMissingScheduledColumn } from "../../../src/lib/scheduling.ts";

/** Acceso a la base D1 `deli-gastro` (binding DB). */
export interface DbEnv {
  DB: SqlDatabase;
}

/** Lee y escribe en D1 con paths al estilo PostgREST (ver d1-rest.ts): misma respuesta que antes, sin red. */
export async function rest<T>(env: DbEnv, path: string, init: RequestInit = {}): Promise<T> {
  if (!env.DB) throw new Error("Falta el binding D1 'DB'");
  return restD1<T>(env.DB, path, init);
}

export const MAX_ATTEMPTS = 6;

interface OrderRow {
  id: string;
  total: number | string;
  delivery_fee: number | string;
  delivery_address: string | null;
  fulfillment?: "delivery" | "pickup" | null;
  payment_method: string | null;
  notes: string | null;
  fudo_order_id: number | null;
  fudo_attempts: number;
  clients: { name: string; phone: string | null } | null;
  order_items: Array<{ product_id: string | null; name: string; qty: number; unit_price: number | string; fudo_options?: OptionForFudo[] | null }>;
}

export interface ClaimedOrder {
  order: OrderForFudo;
  attempts: number;
}

/**
 * Toma el pedido para enviarlo: sube `fudo_attempts` solo si nadie lo tomó antes (mismo valor leído)
 * y todavía no tiene `fudo_order_id`. Así el cron y el pedido directo de la app no lo mandan dos veces.
 */
export async function claimOrder(env: DbEnv, orderId: string): Promise<ClaimedOrder | null> {
  const select = "id,total,delivery_fee,delivery_address,fulfillment,payment_method,notes,fudo_order_id,fudo_attempts,clients(name,phone),order_items(product_id,name,qty,unit_price,fudo_options)";
  const [row] = await rest<OrderRow[]>(
    env,
    `orders?id=eq.${encodeURIComponent(orderId)}&fudo_sync_status=in.(pending,failed)&fudo_order_id=is.null&select=${select}`,
  );
  if (!row || row.fudo_attempts >= MAX_ATTEMPTS) return null;

  const claimed = await rest<unknown[]>(
    env,
    `orders?id=eq.${row.id}&fudo_attempts=eq.${row.fudo_attempts}&fudo_order_id=is.null`,
    { method: "PATCH", body: JSON.stringify({ fudo_attempts: row.fudo_attempts + 1 }) },
  );
  if (claimed.length === 0) return null;

  return {
    attempts: row.fudo_attempts + 1,
    order: {
      id: row.id,
      total: Number(row.total),
      delivery_fee: Number(row.delivery_fee),
      delivery_address: row.delivery_address,
      fulfillment: row.fulfillment === "pickup" ? "pickup" : "delivery",
      payment_method: row.payment_method,
      notes: row.notes,
      client: row.clients,
      items: row.order_items.map((i) => ({ ...i, unit_price: Number(i.unit_price) })),
    },
  };
}

export async function loadMaps(env: DbEnv): Promise<FudoMaps> {
  const [products, payments] = await Promise.all([
    rest<Array<{ product_id: string; fudo_product_id: number }>>(env, "fudo_product_map?select=product_id,fudo_product_id"),
    rest<Array<{ payment_method: string; fudo_payment_method_id: number }>>(env, "fudo_payment_map?select=payment_method,fudo_payment_method_id"),
  ]);
  return {
    products: new Map(products.map((p) => [p.product_id, p.fudo_product_id])),
    payments: new Map(payments.map((p) => [p.payment_method, p.fudo_payment_method_id])),
  };
}

export async function markSent(env: DbEnv, orderId: string, fudoOrderId: number): Promise<void> {
  await rest(env, `orders?id=eq.${orderId}`, {
    method: "PATCH",
    body: JSON.stringify({ fudo_order_id: fudoOrderId, fudo_sync_status: "sent", fudo_error: null, fudo_synced_at: new Date().toISOString() }),
  });
  await logEvent(env, orderId, "fudo_enviado", String(fudoOrderId));
}

export async function markFailed(env: DbEnv, orderId: string, error: string, permanent: boolean): Promise<void> {
  // `skipped` = no se reintenta (falta mapeo o Fudo rechazó el cuerpo); se corrige y se vuelve a `pending` a mano.
  await rest(env, `orders?id=eq.${orderId}`, {
    method: "PATCH",
    body: JSON.stringify({ fudo_sync_status: permanent ? "skipped" : "failed", fudo_error: error.slice(0, 500) }),
  });
  await logEvent(env, orderId, permanent ? "fudo_rechazado" : "fudo_error", error.slice(0, 200));
}

async function logEvent(env: DbEnv, orderId: string, event: string, detail: string): Promise<void> {
  try {
    await rest(env, "order_events", {
      method: "POST",
      headers: { prefer: "return=minimal" },
      body: JSON.stringify({ order_id: orderId, event, actor: "fudo", detail }),
    });
  } catch {
    // La bitácora no debe cambiar el resultado del envío.
  }
}

/** Minutos antes de la hora de un pedido programado en que se manda a Fudo (`global_config.programados_aviso_min`; 45 por defecto). */
async function prepLeadMinutes(env: DbEnv): Promise<number> {
  try {
    const [row] = await rest<Array<{ value: unknown }>>(env, "global_config?key=eq.programados_aviso_min&select=value");
    const n = Number(row?.value);
    return Number.isFinite(n) && n >= 1 ? n : 45;
  } catch {
    return 45;
  }
}

/**
 * Pendientes y fallidos para el cron: los de más de 1 minuto (el envío directo ya tuvo su oportunidad).
 * Un pedido programado (`scheduled_for`) se manda recién cuando falta `programados_aviso_min` para su hora:
 * Fudo no tiene hora programada y el pedido tiene que entrar a la cocina cuando hay que prepararlo.
 */
export async function listRetryable(env: DbEnv, limit = 20, now = Date.now()): Promise<string[]> {
  const before = new Date(now - 60_000).toISOString();
  const base = `orders?fudo_sync_status=in.(pending,failed)&fudo_order_id=is.null&fudo_attempts=lt.${MAX_ATTEMPTS}&created_at=lt.${before}&select=id,created_at&order=created_at.asc&limit=${limit}`;
  try {
    // El filtro va en SQL (sin `or` en el traductor: dos consultas con límite exacto cada una), así los programados
    // lejanos no ocupan lugar y no tapan a los pedidos inmediatos.
    const dueBefore = new Date(now + (await prepLeadMinutes(env)) * 60_000).toISOString();
    const [immediate, due] = await Promise.all([
      rest<Array<{ id: string; created_at: string }>>(env, `${base}&scheduled_for=is.null`),
      rest<Array<{ id: string; created_at: string }>>(env, `${base}&scheduled_for=lte.${dueBefore}`),
    ]);
    return [...immediate, ...due]
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .slice(0, limit)
      .map((r) => r.id);
  } catch (e: unknown) {
    // Desplegado antes que la migración 0036: la columna no existe y todos los pedidos son inmediatos.
    if (!isMissingScheduledColumn(e)) throw e;
    const rows = await rest<Array<{ id: string }>>(env, base);
    return rows.map((r) => r.id);
  }
}
