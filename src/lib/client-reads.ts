import type { createAdminClient } from "@/utils/db/admin";
import { CLIENT_ORDER_SELECT, dataFor, demoOrD1, type Actor, type ClientOrderField } from "@/lib/data";
import type { Database } from "@/types/database";
import type { CreditMovementRow } from "@/lib/credit-view";

/** Pedido tal como lo recibe el cliente: solo CLIENT_ORDER_FIELDS. */
export type ClientOrderRow = Pick<Database["public"]["Tables"]["orders"]["Row"], ClientOrderField>;

/**
 * Lecturas del portal cliente: D1 filtra por el user_id del actor (la sesión);
 * el modo demo (base en memoria) filtra por `clientId`, resuelto por requireClient/requireClientPage.
 */
type Db = ReturnType<typeof createAdminClient>;

export interface ClientContext {
  db: Db;
  userId: string;
  clientId: string;
}

const actorOf = (ctx: ClientContext): Actor => ({ kind: "cliente", userId: ctx.userId });

async function rows<T>(q: PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data ?? [];
}

/** Para páginas: ante un error de lectura muestra el valor vacío (como antes) y lo deja en el log. */
export async function orFallback<T>(p: Promise<T>, fallback: T): Promise<T> {
  try {
    return await p;
  } catch (err) {
    console.error("[client] lectura", err instanceof Error ? err.message : err);
    return fallback;
  }
}

/** Pedidos propios, más recientes primero (máx. 50). */
export async function clientOrders(ctx: ClientContext) {
  return demoOrD1(
    async () =>
      (await rows(
        ctx.db.from("orders").select(CLIENT_ORDER_SELECT).eq("client_id", ctx.clientId).order("created_at", { ascending: false }).limit(50),
      )) as unknown as ClientOrderRow[],
    async () => (await dataFor(actorOf(ctx))).clientViews.orders(50)
  );
}

/** Un pedido propio, o null. */
export async function clientOrder(ctx: ClientContext, orderId: string) {
  const [order] = await demoOrD1(
    async () => {
      const { data, error } = await ctx.db.from("orders").select(CLIENT_ORDER_SELECT).eq("id", orderId).eq("client_id", ctx.clientId).maybeSingle();
      if (error) throw new Error(error.message);
      return data ? [data as unknown as ClientOrderRow] : [];
    },
    async () => {
      const o = await (await dataFor(actorOf(ctx))).clientViews.order(orderId);
      return o ? [o] : [];
    }
  );
  return order ?? null;
}

/** Ids de pedidos propios ya reseñados. */
export async function clientReviewedOrderIds(ctx: ClientContext): Promise<Set<string>> {
  const list = await demoOrD1(
    async () => (await rows(ctx.db.from("reviews").select("order_id").eq("client_id", ctx.clientId))).map((r) => ({ id: r.order_id })),
    async () => (await dataFor(actorOf(ctx))).clientViews.reviewedOrderIds()
  );
  return new Set(list.map((r) => r.id));
}

/** Últimos movimientos de puntos propios. */
export async function clientLedger(ctx: ClientContext, limit = 10) {
  return demoOrD1(
    () =>
      rows(
        ctx.db.from("points_ledger").select("id, delta, description, created_at").eq("client_id", ctx.clientId)
          .order("created_at", { ascending: false }).limit(limit),
      ),
    async () => (await dataFor(actorOf(ctx))).clientViews.ledger(limit)
  );
}

/** Puntos acreditados por pedido propio (solo asientos positivos). */
export async function clientEarnedByOrder(ctx: ClientContext): Promise<Map<string, number>> {
  const list = await demoOrD1(
    async () => {
      const ledger = await rows(ctx.db.from("points_ledger").select("order_id, delta").eq("client_id", ctx.clientId).gt("delta", 0));
      const sums = new Map<string, number>();
      for (const r of ledger) if (r.order_id) sums.set(r.order_id, (sums.get(r.order_id) ?? 0) + r.delta);
      return [...sums].map(([id, delta]) => ({ id, delta }));
    },
    async () => (await dataFor(actorOf(ctx))).clientViews.earnedByOrder()
  );
  return new Map(list.map((r) => [r.id, r.delta]));
}

/** Últimos movimientos de saldo a favor propios (solo motivo, monto, fecha y pedido; sin descripción interna). */
export async function clientCreditLedger(ctx: ClientContext, limit = 10) {
  return demoOrD1(
    async () =>
      (await rows(
        ctx.db.from("credit_ledger").select("id, delta, motivo, order_id, created_at").eq("client_id", ctx.clientId)
          .order("created_at", { ascending: false }).limit(limit),
      )) as unknown as CreditMovementRow[],
    async () => (await dataFor(actorOf(ctx))).clientViews.creditLedger(limit)
  );
}
