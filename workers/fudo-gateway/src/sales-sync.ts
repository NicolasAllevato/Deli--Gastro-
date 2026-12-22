import { linkAnonymousClients } from "./anon-client.ts";
import { loadLinkCandidates, planAppLinks, saveAppLinks } from "./app-link.ts";
import { forwardLinkedStatuses, type AppNotifyEnv } from "./linked-status.ts";
import { parseFudoCustomers, planCustomersImport, type ExistingClient } from "./customers.ts";
import { rest, type DbEnv } from "./db";
import { geocodeNewOrders } from "./geocode.ts";
import { loadCatalogIndex } from "./catalog-index.ts";
import { computeSaleDiscount, parseFudoDiscounts, type FudoDiscount, type SaleDiscount } from "./discounts.ts";
import { MAX_LINE_REPAIRS_PER_RUN, ordersNeedingLines, repairOrderLines } from "./line-repair.ts";
import { ordersNeedingRefresh, refreshOrderLines, type StoredLine } from "./line-refresh.ts";
import { shiftDay, soleCourier } from "../../../src/lib/courier-shift-day.ts";
import { COURIER_ASSIGN_MODE_KEY, buildCandidates, courierPicker, parseAssignMode, type CourierRef } from "../../../src/lib/courier-assign.ts";
import { QUICK_SALES_WINDOW_HOURS } from "./cron-schedule.ts";
import { FudoError, listPublicResource, publicGet, type FudoEnv } from "./fudo";
import { creditFudoSalePoints, loadVerifiedAccounts } from "./sales-points.ts";
import { parseFudoItem, parseFudoSales, parsePaymentMethods, parsePaymentRows, paymentMethodIds, clientsByAttributableFudoId, clientsByUnownedPhone, clientsByVerifiedPhone, planSalesImport, salePaymentLines, uniqueSalesById, type AnonRelink, type ExistingOrder, type FudoItem, type FudoSale, type SalesRange } from "./sales.ts";

/**
 * Importa ventas (delivery y take away) y clientes de Fudo a la app. Usa los planes puros de `sales.ts` y
 * `customers.ts`; acá solo hay lectura de Fudo y escritura en D1 con paths estilo PostgREST. Ambos aceptan `dryRun`.
 */

export interface SalesSyncSummary {
  salesSeen: number;
  ordersCreated: number;
  ordersUpdated: number;
  ordersRelinked?: number;
  ordersEnriched?: number;
  /** Pedidos que habían entrado sin líneas y se completaron en esta corrida. */
  linesRepaired?: number;
  /** Pedidos con líneas que cambiaron en Fudo (ítem agregado, anulado o cambiado) y se reemplazaron. */
  linesRefreshed?: number;
  dryRun: boolean;
}

export interface CustomersSyncSummary {
  customersSeen: number;
  clientsCreated: number;
  clientsUpdated: number;
  dryRun: boolean;
}

/** Ventana de ventas que se revisa en cada corrida (las anteriores ya se importaron y no cambian más). */
export const DEFAULT_SALES_WINDOW_HOURS = 48;
/** Pedidos abiertos más viejos que la ventana que se releen por id en cada corrida completa. */
const MAX_STALE_OPEN_PER_RUN = 10;
/** Pedidos abiertos que se miran (por tramo) para elegir los que se releen en la corrida. */
const MAX_STALE_OPEN_SCAN = 200;
/** Tope de actualizaciones de clientes por corrida: cada una es un PATCH (límite de subrequests del Worker). */
const MAX_CLIENT_UPDATES_PER_RUN = 300;
/** Tope de pedidos viejos a los que se les completa el detalle de pagos por corrida: cada uno es un PATCH. */
const MAX_PAYMENT_FILLS_PER_RUN = 10;
/** Tope de pedidos viejos a los que se les completa nombre/dirección o cliente por corrida: cada uno es un PATCH. */
const MAX_DETAIL_FILLS_PER_RUN = 30;
const ID_BATCH = 80; // D1: in() admite hasta 90 valores (MAX_IN en plan-sql.ts)
const IMPORTED_SALE_TYPES = ["DELIVERY", "TAKEAWAY"] as const;

const fudoDate = (d: Date): string => d.toISOString().slice(0, 19);
const chunk = <T,>(items: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
const MERGE_MIN = { prefer: "return=minimal,resolution=merge-duplicates" };

export async function logRun(env: DbEnv, kind: "sales" | "customers", created: number, updated: number, error: string | null): Promise<void> {
  try {
    await rest(env, "fudo_sync_runs", {
      method: "POST",
      headers: { prefer: "return=minimal" },
      body: JSON.stringify({ kind, ok: error === null, products_created: created, products_updated: updated, error: error?.slice(0, 500) ?? null }),
    });
  } catch {
    // La bitácora no cambia el resultado.
  }
}

/** Lista PostgREST `in.(...)` con cada nombre entre comillas (pueden tener espacios o comas). */
const inList = (names: readonly string[]): string =>
  encodeURIComponent(`(${names.map((n) => `"${n.replace(/["\\]/g, "")}"`).join(",")})`);

/** Selector del modo automático: carga en curso y última asignación de cada habilitado hoy. */
async function automaticPicker(env: DbEnv, approved: readonly CourierRef[]): Promise<() => CourierRef | null> {
  if (approved.length === 0) return () => null;
  const ids = approved.map((c) => c.userId);
  const names = [...new Set(approved.map((c) => c.name))];
  const [active, events] = await Promise.all([
    rest<Array<{ courier_user_id: string | null }>>(env, `orders?status=in.(${encodeURIComponent('"En Preparación","En Camino"')})&courier_user_id=in.${inList(ids)}&select=courier_user_id`),
    rest<Array<{ detail: string | null; created_at: string }>>(env, `order_events?event=eq.assigned&detail=in.${inList(names)}&select=detail,created_at&order=created_at.desc&limit=500`),
  ]);
  const lastAssigned = new Map<string, string>();
  for (const e of events) if (e.detail && !lastAssigned.has(e.detail)) lastAssigned.set(e.detail, e.created_at);
  return courierPicker(buildCandidates(approved, active.map((o) => o.courier_user_id), lastAssigned), new Date().toISOString());
}

/** Ítems de la venta: los del listado si vinieron; si no, la pide sola con `include=items`. */
async function saleItemsFor(
  env: FudoEnv,
  sale: { itemIds: number[] } | undefined,
  fudoOrderId: number,
  itemsById: ReadonlyMap<number, FudoItem>,
): Promise<{ items: FudoItem[]; fetched: boolean }> {
  const fromList = (sale?.itemIds ?? []).map((id) => itemsById.get(id)).filter((i): i is FudoItem => i !== undefined);
  if (fromList.length > 0) return { items: fromList, fetched: false };
  const res = await publicGet(env, `sales/${fudoOrderId}?include=items`);
  if (!res.ok) return { items: [], fetched: true };
  const body = (await res.json()) as { data?: unknown; included?: unknown };
  const [fresh] = parseFudoSales({ data: [body.data] });
  const byId = new Map<number, FudoItem>();
  for (const raw of Array.isArray(body.included) ? body.included : []) {
    if ((raw as { type?: unknown }).type !== "Item") continue;
    const item = parseFudoItem(raw);
    if (item) byId.set(item.id, item);
  }
  return { items: (fresh?.itemIds ?? []).map((id) => byId.get(id)).filter((i): i is FudoItem => i !== undefined), fetched: true };
}

const FINAL_STATUSES = encodeURIComponent('"Finalizados","Cancelado"');

/** `max` elementos desde una posición que avanza con `rotation` (con vuelta al principio): cada corrida mira otro grupo. */
export function rotatingSlice<T>(items: readonly T[], max: number, rotation: number): T[] {
  if (items.length <= max) return [...items];
  const start = (rotation * max) % items.length;
  return Array.from({ length: max }, (_, i) => items[(start + i) % items.length]);
}

/**
 * Pedidos de Fudo todavía abiertos cuya venta no vino en el listado (se releen por id): los de fuera de la ventana y los de
 * dentro que el listado ya no devuelve porque la venta cambió de tipo (p. ej. pasó a salón). Los cupos rotan: una venta que Fudo
 * ya no devuelve (404) no ocupa para siempre los lugares de las demás.
 */
async function staleOpenSaleIds(env: DbEnv, windowStart: Date, alreadyRead: ReadonlySet<number>, rotation: number): Promise<number[]> {
  const open = `orders?channel=eq.fudo&fudo_order_id=not.is.null&status=not.in.(${FINAL_STATUSES})`;
  const [outside, inside] = await Promise.all([
    rest<Array<{ fudo_order_id: number }>>(env, `${open}&created_at=lt.${fudoDate(windowStart)}Z&select=fudo_order_id&order=created_at.asc&limit=${MAX_STALE_OPEN_SCAN}`),
    rest<Array<{ fudo_order_id: number }>>(env, `${open}&created_at=gte.${fudoDate(windowStart)}Z&select=fudo_order_id&order=created_at.asc&limit=${MAX_STALE_OPEN_SCAN}`),
  ]);
  const unread = [...outside, ...inside].map((r) => r.fudo_order_id).filter((id) => !alreadyRead.has(id));
  return rotatingSlice(unread, MAX_STALE_OPEN_PER_RUN, rotation);
}

/**
 * Variantes del `include` del listado de ventas, de la más completa a la más pobre: si Fudo rechaza con 400 algo no
 * documentado (`customer`, `discounts`), se sigue sin eso para no frenar la sync. `discounts` dice si la variante trae descuentos.
 */
const SALE_INCLUDES: ReadonlyArray<{ include: string; discounts: boolean }> = [
  { include: "items,payments,customer,discounts.discountTemplate", discounts: true },
  { include: "items,payments,discounts.discountTemplate", discounts: true },
  { include: "items,payments,customer", discounts: false },
  { include: "items,payments", discounts: false },
];

async function listSalesPage(env: FudoEnv, query: string): Promise<{ page: Awaited<ReturnType<typeof listPublicResource>>; discounts: boolean }> {
  for (const [i, variant] of SALE_INCLUDES.entries()) {
    try {
      return { page: await listPublicResource(env, "sales", `${query}&include=${variant.include}`), discounts: variant.discounts };
    } catch (err) {
      if (!(err instanceof FudoError && err.status === 400) || i === SALE_INCLUDES.length - 1) throw err;
    }
  }
  throw new Error("sin variantes de include");
}

/** Una venta por id con sus pagos y descuentos; null si Fudo no la devuelve (no frena a las demás). */
async function readSaleById(env: FudoEnv, id: number): Promise<{ sale: ReturnType<typeof parseFudoSales>[number]; included: unknown[]; discounts: boolean } | null> {
  try {
    let discounts = true;
    let res = await publicGet(env, `sales/${id}?include=items,payments,discounts.discountTemplate`);
    if (res.status === 400) {
      discounts = false;
      res = await publicGet(env, `sales/${id}?include=items,payments`);
    }
    if (!res.ok) {
      console.error("[sales-sync] venta abierta vieja", id, res.status);
      return null;
    }
    const body = (await res.json()) as { data?: unknown; included?: unknown };
    const [sale] = parseFudoSales({ data: [body.data] });
    return sale ? { sale, included: Array.isArray(body.included) ? body.included : [], discounts } : null;
  } catch (e) {
    console.error("[sales-sync] venta abierta vieja", id, e instanceof Error ? e.message : e);
    return null;
  }
}

/** Pasa pedidos del cliente anónimo «Sin nombre» al cliente real o al anónimo con su nombre; no toca clientes existentes. */
async function relinkAnonymous(env: DbEnv, relinks: readonly AnonRelink[]): Promise<void> {
  const unresolved = relinks.filter((r) => r.to_client_id === null);
  const linked = await linkAnonymousClients(
    (path, init) => rest(env, path, init),
    unresolved.map((r) => ({ client_id: null as string | null, customer_name: r.customer_name, fudo_source: r.fudo_source, fudo_sale_type: r.fudo_sale_type, orderId: r.id })),
  );
  const resolved = new Map(linked.map((l) => [l.orderId, l.client_id]));
  for (const r of relinks) {
    const to = r.to_client_id ?? resolved.get(r.id) ?? null;
    if (!to || to === r.from_client_id) continue;
    await rest(env, `orders?id=eq.${r.id}&channel=eq.fudo&client_id=eq.${r.from_client_id}`, {
      method: "PATCH",
      headers: { prefer: "return=minimal" },
      body: JSON.stringify({ client_id: to }),
    });
  }
}

/**
 * `quick`: corrida de los minutos sin ciclo completo (ventana corta, sin releer pedidos viejos).
 * Sin rango explícito, la corrida completa también relee los pedidos abiertos que quedaron fuera de la ventana.
 */
export async function syncSales(env: FudoEnv & DbEnv & AppNotifyEnv, dryRun = false, window: SalesRange | null = null, opts: { quick?: boolean } = {}): Promise<SalesSyncSummary> {
  try {
    const to = window?.to ?? new Date();
    const hours = opts.quick ? QUICK_SALES_WINDOW_HOURS : DEFAULT_SALES_WINDOW_HOURS;
    const from = window?.from ?? new Date(to.getTime() - hours * 3_600_000);
    const range = `filter[createdAt]=and(gte.${fudoDate(from)},lte.${fudoDate(to)})&sort=-createdAt`;
    // Fudo solo acepta `filter[saleType]=eq.<TIPO>` (rechaza `in.(...)` con 400): una consulta por tipo.
    // `include=items` trae los ítems en la misma respuesta: leerlos uno por uno agota los subrequests del Worker.
    // `payments` da el medio de pago, del que sale el canal (PedidosYa, Rappi, Morfy o local).
    let listedWithoutDiscounts = false;
    const listed: FudoSale[] = [];
    const itemsById = new Map<number, FudoItem>();
    const discountsById = new Map<number, FudoDiscount>();
    const discountsRead = new Set<number>();
    const methodByPayment = new Map<number, number>();
    const paymentRows = new Map<number, ReturnType<typeof parsePaymentRows> extends Map<number, infer R> ? R : never>();
    for (const type of IMPORTED_SALE_TYPES) {
      const query = `${range}&filter[saleType]=eq.${type}`;
      const { page, discounts } = await listSalesPage(env, query);
      const parsed = parseFudoSales(page);
      listed.push(...parsed);
      if (discounts) for (const s of parsed) discountsRead.add(s.id);
      else listedWithoutDiscounts = true;
      for (const [id, d] of parseFudoDiscounts(page.included)) discountsById.set(id, d);
      for (const raw of page.included) {
        if ((raw as { type?: unknown }).type !== "Item") continue;
        const item = parseFudoItem(raw);
        if (item) itemsById.set(item.id, item);
      }
      for (const [payment, method] of paymentMethodIds(page.included)) methodByPayment.set(payment, method);
      for (const [payment, row] of parsePaymentRows(page.included)) paymentRows.set(payment, row);
    }
    if (listedWithoutDiscounts) console.warn("[sales-sync] Fudo rechazó incluir descuentos: las ventas de esta corrida no actualizan el descuento");
    if (!window && !opts.quick) {
      const read = new Set(listed.map((s) => s.id));
      for (const id of await staleOpenSaleIds(env, from, read, Math.floor(Date.now() / 300_000))) {
        const found = await readSaleById(env, id);
        if (!found) continue;
        listed.push(found.sale);
        if (found.discounts) discountsRead.add(found.sale.id);
        for (const [did, d] of parseFudoDiscounts(found.included)) discountsById.set(did, d);
        for (const raw of found.included) {
          if ((raw as { type?: unknown }).type !== "Item") continue;
          const item = parseFudoItem(raw);
          if (item) itemsById.set(item.id, item);
        }
        for (const [payment, method] of paymentMethodIds(found.included)) methodByPayment.set(payment, method);
        for (const [payment, row] of parsePaymentRows(found.included)) paymentRows.set(payment, row);
      }
    }
    const sales = uniqueSalesById(listed);
    if (sales.length === 0) return { salesSeen: 0, ordersCreated: 0, ordersUpdated: 0, dryRun };

    const existing: ExistingOrder[] = [];
    for (const ids of chunk(sales.map((s) => s.id), ID_BATCH)) {
      existing.push(...(await rest<ExistingOrder[]>(env, `orders?fudo_order_id=in.(${ids.join(",")})&select=id,fudo_order_id,channel,status,fudo_sale_state,client_id,fudo_source,fudo_payments,total,discount,discount_label,picked_up_at,courier_name,courier_user_id,customer_name,delivery_address`)));
    }
    const known = new Set(existing.map((o) => o.fudo_order_id));

    // Ventas que la app creó en Fudo: su pedido ya existe. Cruza por fudo_sale_id (venta creada por la API pública) o por
    // fudo_linked_sale_id (venta del pedido enviado por /orders, que no comparte id con la API pública).
    const ownSaleIds = new Set<number>();
    for (const ids of chunk(sales.filter((s) => !known.has(s.id)).map((s) => s.id), ID_BATCH)) {
      const rows = await rest<Array<{ fudo_sale_id: number }>>(env, `orders?fudo_sale_id=in.(${ids.join(",")})&select=fudo_sale_id`);
      for (const r of rows) ownSaleIds.add(Number(r.fudo_sale_id));
      const linkedRows = await rest<Array<{ fudo_linked_sale_id: number }>>(env, `orders?fudo_linked_sale_id=in.(${ids.join(",")})&select=fudo_linked_sale_id`);
      for (const r of linkedRows) ownSaleIds.add(Number(r.fudo_linked_sale_id));
    }
    // Una venta DELIVERY nueva puede ser un pedido de la app: se vincula en vez de importarse, o espera si su envío todavía no se confirmó.
    const newDeliveries = sales.filter((s) => s.saleType === "DELIVERY" && !known.has(s.id) && !ownSaleIds.has(s.id));
    const appLinks = planAppLinks(newDeliveries, await loadLinkCandidates(env, newDeliveries), Date.now());
    for (const { saleId } of appLinks.links) ownSaleIds.add(saleId);
    for (const saleId of appLinks.deferred) ownSaleIds.add(saleId);

    const itemsBySale = new Map<number, FudoItem[]>();
    for (const sale of sales) {
      if (!known.has(sale.id) && !ownSaleIds.has(sale.id)) itemsBySale.set(sale.id, sale.itemIds.map((id) => itemsById.get(id)).filter((i): i is FudoItem => i !== undefined));
    }

    const methodNames = parsePaymentMethods((await listPublicResource(env, "payment-methods")).data);
    const paymentNamesBySale = new Map(
      sales.map((s) => [s.id, s.paymentIds.map((p) => methodNames.get(methodByPayment.get(p) ?? -1)).filter((n): n is string => Boolean(n))]),
    );

    const paymentLinesBySale = new Map(sales.map((s) => [s.id, salePaymentLines(s.paymentIds, paymentRows, methodNames)]));

    // Pedidos ya importados que quedaron sin líneas (la venta entró vacía y se completó después).
    // Una venta que pasó a salón solo sigue su estado: sus líneas y su total no se reparan ni se refrescan.
    const lineSales = sales.filter((s) => s.saleType !== "EAT-IN");
    const saleIds = new Set(lineSales.map((s) => s.id));
    const storedByOrder = new Map<string, StoredLine[]>();
    for (const ids of chunk(existing.map((o) => o.id), ID_BATCH)) {
      const rows = await rest<Array<StoredLine & { order_id: string }>>(env, `order_items?order_id=in.(${ids.join(",")})&select=order_id,qty,unit_price,fudo_product_id`);
      for (const { order_id, ...line } of rows) storedByOrder.set(order_id, [...(storedByOrder.get(order_id) ?? []), line]);
    }
    const orderIdsWithLines = new Set(storedByOrder.keys());
    // La franja de 10 minutos rota los cupos: los que siguen vacíos en Fudo no ocupan siempre los mismos.
    const rotation = Math.floor(Date.now() / 600_000);
    const emptiedSaleIds = new Set(
      sales.filter((s) => s.itemIds.length > 0 && s.itemIds.every((id) => itemsById.get(id)?.canceled === true)).map((s) => s.id),
    );
    const repairs = ordersNeedingLines(existing, orderIdsWithLines, saleIds, MAX_LINE_REPAIRS_PER_RUN, rotation, emptiedSaleIds);

    const refreshInput = { existing, sales: new Map(lineSales.map((s) => [s.id, s])), itemsById, storedByOrder };
    // `differing` = todos los que cambiaron en Fudo; `refreshes` = los que entran en el cupo de esta corrida.
    const differing = ordersNeedingRefresh({ ...refreshInput, max: Number.POSITIVE_INFINITY });
    const refreshes = ordersNeedingRefresh({ ...refreshInput, rotation });
    const discountBySale = saleDiscounts(sales, discountsRead, itemsById, discountsById);

    const needsLines = itemsBySale.size > 0 || repairs.length > 0 || refreshes.length > 0;
    const [productMap, clients, catalog] = await Promise.all([
      rest<Array<{ fudo_product_id: number; product_id: string; products: { name: string } | null }>>(
        env,
        "fudo_product_map?select=fudo_product_id,product_id,products(name)",
      ),
      rest<Array<{ id: string; phone: string | null; address: string | null; fudo_customer_id: number | null; is_anonymous: number | boolean | null; user_id: string | null }>>(env, "clients?select=id,phone,address,fudo_customer_id,is_anonymous,user_id"),
      // Solo hace falta para ventas nuevas: el catálogo da nombres, genéricos y opciones.
      needsLines ? loadCatalogIndex(env) : Promise.resolve(undefined),
    ]);
    const clientsByPhone = clientsByUnownedPhone(clients);
    // Cuenta única (migración 0046): sin la columna no hay cuentas verificadas; cualquier otro error frena la corrida.
    const verified = await loadVerifiedAccounts(env);

    // Deliveries que Fudo marca "Enviado": en modo libre los recibe el único habilitado hoy (si hay uno solo);
    // en automático, el habilitado con menos pedidos en curso. Se consulta solo si hay alguno.
    let soleCourierRef: CourierRef | null = null;
    let assignCourier: (() => CourierRef | null) | undefined;
    let autoMode = false;
    if (sales.some((s) => s.saleType === "DELIVERY" && s.saleState === "DELIVERY-SENT")) {
      const [approved, modeRows] = await Promise.all([
        rest<Array<{ user_id: string; courier_name: string }>>(env, `courier_shifts?shift_day=eq.${shiftDay()}&status=eq.approved&select=user_id,courier_name`),
        rest<Array<{ value: unknown }>>(env, `global_config?key=eq.${COURIER_ASSIGN_MODE_KEY}&select=value`),
      ]);
      const mode = parseAssignMode(modeRows[0]?.value);
      const couriers = approved.map((r) => ({ userId: r.user_id, name: r.courier_name }));
      if (mode === "automatico") {
        autoMode = true;
        assignCourier = await automaticPicker(env, couriers);
      } else if (mode === "libre") {
        soleCourierRef = soleCourier(couriers);
      }
    }
    const plan = planSalesImport({
      soleCourier: soleCourierRef,
      assignCourier,
      sales,
      ownSaleIds,
      itemsBySale,
      productsByFudoId: new Map(productMap.map((m) => [m.fudo_product_id, { id: m.product_id, name: m.products?.name ?? `Producto Fudo #${m.fudo_product_id}` }])),
      catalog,
      existing,
      clientsByFudoId: clientsByAttributableFudoId(clients, new Set(verified.map((v) => v.id))),
      clientsByPhone,
      clientsByVerifiedPhone: clientsByVerifiedPhone(verified),
      verifiedSince: new Map(verified.map((v) => [v.id, v.phone_verified_at])),
      paymentNamesBySale,
      paymentLinesBySale,
      discountBySale,
      anonymousClientIds: new Set(clients.filter((c) => c.is_anonymous === true || c.is_anonymous === 1).map((c) => c.id)),
      clientAddressById: new Map(clients.filter((c) => c.address).map((c) => [c.id, c.address as string])),
    });

    let linesRepaired = 0;
    let linesRefreshed = 0;
    if (!dryRun) await saveAppLinks(env, appLinks.links);
    let repairRequests = 0;
    let pointsWrites = 0;
    if (!dryRun) {
      // En lotes: un POST de pedidos y otro de ítems por lote, para no agotar los subrequests del Worker.
      for (const rawBatch of chunk(plan.inserts, ID_BATCH)) {
        // D1 no tiene el trigger orders_link_fudo_client: el cliente anónimo del canal se asigna acá.
        const batch = await linkAnonymousClients((path, init) => rest(env, path, init), rawBatch);
        // ignore-duplicates: si dos corridas se pisan, la venta igual entra una sola vez (fudo_order_id único).
        // Solo vuelven las filas insertadas, así que los ítems se cuelgan solo de esas.
        const created = await rest<Array<{ id: string; fudo_order_id: number }>>(env, "orders?on_conflict=fudo_order_id&select=id,fudo_order_id", {
          method: "POST",
          headers: { prefer: "return=representation,resolution=ignore-duplicates" },
          body: JSON.stringify(batch.map(({ lines: _lines, ...row }) => row)),
        });
        const idByFudo = new Map(created.map((c) => [c.fudo_order_id, c.id]));
        const items = batch.flatMap((o) => {
          const orderId = idByFudo.get(o.fudo_order_id);
          return orderId ? o.lines.map((l) => ({ ...l, order_id: orderId })) : [];
        });
        const assigned = autoMode ? batch.flatMap((o) => (o.courier_name && idByFudo.get(o.fudo_order_id) ? [{ order_id: idByFudo.get(o.fudo_order_id), event: "assigned", actor: "fudo", detail: o.courier_name }] : [])) : [];
        if (assigned.length) {
          await rest(env, "order_events", { method: "POST", headers: { prefer: "return=minimal" }, body: JSON.stringify(assigned) });
        }
        if (items.length) {
          await rest(env, "order_items", { method: "POST", headers: { prefer: "return=minimal" }, body: JSON.stringify(items) });
        }
      }
      // Con dos corridas pisadas, el PATCH con guarda solo pega en una: la bitácora toma solo los pedidos que de verdad se asignaron.
      const assignedNow: typeof plan.autoAssign = [];
      for (const a of plan.autoAssign) {
        const patched = await rest<Array<{ id: string }>>(env, `orders?id=eq.${a.id}&channel=eq.fudo&courier_name=is.null&courier_user_id=is.null&select=id`, {
          method: "PATCH",
          headers: { prefer: "return=representation" },
          body: JSON.stringify({ courier_name: a.courier_name, courier_user_id: a.courier_user_id }),
        });
        if (patched.length > 0) assignedNow.push(a);
      }
      // En automático la asignación queda en la bitácora: el desempate usa la última que recibió cada uno.
      if (autoMode && assignedNow.length) {
        await rest(env, "order_events", {
          method: "POST",
          headers: { prefer: "return=minimal" },
          body: JSON.stringify(assignedNow.map((a) => ({ order_id: a.id, event: "assigned", actor: "fudo", detail: a.courier_name }))),
        });
      }
      for (const { id, ...patch } of plan.updates) {
        await rest(env, `orders?id=eq.${id}&channel=eq.fudo`, {
          method: "PATCH",
          headers: { prefer: "return=minimal" },
          body: JSON.stringify(patch),
        });
      }
      // Un PATCH por cliente (no por pedido); client_id=is.null para no pisar uno asignado entre tanto.
      for (const r of plan.relinks) {
        for (const ids of chunk(r.orderIds, ID_BATCH)) {
          await rest(env, `orders?id=in.(${ids.join(",")})&channel=eq.fudo&client_id=is.null`, {
            method: "PATCH",
            headers: { prefer: "return=minimal" },
            body: JSON.stringify({ client_id: r.client_id }),
          });
        }
      }
      for (const { id, ...patch } of plan.detailFills.slice(0, MAX_DETAIL_FILLS_PER_RUN)) {
        const guards = [patch.customer_name ? "&customer_name=is.null" : "", patch.delivery_address ? "&delivery_address=is.null" : ""].join("");
        await rest(env, `orders?id=eq.${id}&channel=eq.fudo${guards}`, { method: "PATCH", headers: { prefer: "return=minimal" }, body: JSON.stringify(patch) });
      }
      await relinkAnonymous(env, plan.anonRelinks.slice(0, MAX_DETAIL_FILLS_PER_RUN));
      // Agrupados por valores iguales: un PATCH por combinación canal/nombre/medio, no por pedido.
      const groups = new Map<string, { body: Omit<(typeof plan.enrich)[number], "id">; ids: string[] }>();
      for (const { id, ...body } of plan.enrich) {
        const key = JSON.stringify(body);
        groups.set(key, { body, ids: [...(groups.get(key)?.ids ?? []), id] });
      }
      for (const { body, ids: all } of groups.values()) {
        for (const ids of chunk(all, ID_BATCH)) {
          await rest(env, `orders?id=in.(${ids.join(",")})&channel=eq.fudo&fudo_source=is.null`, {
            method: "PATCH",
            headers: { prefer: "return=minimal" },
            body: JSON.stringify(body),
          });
        }
      }
      for (const { id, fudo_payments } of plan.paymentFills.slice(0, MAX_PAYMENT_FILLS_PER_RUN)) {
        await rest(env, `orders?id=eq.${id}&channel=eq.fudo&fudo_payments=is.null`, {
          method: "PATCH",
          headers: { prefer: "return=minimal" },
          body: JSON.stringify({ fudo_payments }),
        });
      }
      const saleById = new Map(sales.map((x) => [x.id, x]));
      const mappedProducts = new Map(productMap.map((m) => [m.fudo_product_id, { id: m.product_id, name: m.products?.name ?? `Producto Fudo #${m.fudo_product_id}` }]));
      const repair = repairs.length
        ? await repairOrderLines({
            db: env.DB, orders: repairs, mapped: mappedProducts, catalog: catalog ?? (await loadCatalogIndex(env)), dryRun: false,
            loadItems: (o) => saleItemsFor(env, saleById.get(o.fudo_order_id), o.fudo_order_id, itemsById),
            onError: (o, e) => console.error("[sales-sync] reparar líneas", o.fudo_order_id, e instanceof Error ? e.message : e),
          })
        : { repaired: 0, subrequests: 0 };
      linesRepaired = repair.repaired;
      repairRequests = repair.subrequests;
      let refreshedIds = new Set<string>();
      if (refreshes.length) {
        const refreshCatalog = catalog ?? (await loadCatalogIndex(env));
        // Con el catálogo vacío (Fudo falló) los nombres saldrían degradados: no se reemplaza nada y queda para la próxima.
        if (refreshCatalog.products.size === 0) {
          console.warn("[sales-sync] catálogo de Fudo vacío: no se refrescan líneas en esta corrida");
        } else {
          const refresh = await refreshOrderLines({
            db: env.DB, orders: refreshes, mapped: mappedProducts, catalog: refreshCatalog,
            onError: (o, e) => console.error("[sales-sync] refrescar líneas", o.fudo_order_id, e instanceof Error ? e.message : e),
          });
          linesRefreshed = refresh.refreshed;
          repairRequests += refresh.subrequests;
          refreshedIds = new Set(refresh.refreshedIds);
        }
      }
      // Con líneas viejas el cálculo de puntos saldría mal: se acreditan cuando converjan (la próxima corrida las vuelve a tomar).
      const staleSaleIds = new Set(differing.filter((c) => !refreshedIds.has(c.id)).map((c) => c.fudo_order_id));
      await forwardLinkedStatuses(env, sales);
      pointsWrites = await creditSalePoints(env, sales.filter((x) => !staleSaleIds.has(x.id)).map((x) => x.id));
      const relinked = plan.relinks.reduce((n, r) => n + r.orderIds.length, 0);
      if (plan.inserts.length || plan.updates.length || relinked) await logRun(env, "sales", plan.inserts.length, plan.updates.length + relinked, null);
      const priorWrites = Math.ceil(existing.length / ID_BATCH) + repairRequests + plan.updates.length + plan.relinks.length + groups.size + Math.min(plan.paymentFills.length, MAX_PAYMENT_FILLS_PER_RUN) + chunk(plan.inserts, ID_BATCH).length * 2 + pointsWrites;
      await geocodeNewOrders(env, priorWrites);
    }
    const ordersRelinked = plan.relinks.reduce((n, r) => n + r.orderIds.length, 0);
    return { salesSeen: sales.length, ordersCreated: plan.inserts.length, ordersUpdated: plan.updates.length, ordersRelinked, ordersEnriched: plan.enrich.length, linesRepaired, linesRefreshed, dryRun };
  } catch (e) {
    if (!dryRun) await logRun(env, "sales", 0, 0, e instanceof Error ? e.message : String(e));
    throw e;
  }
}

/**
 * Descuento de cada venta cuyos descuentos se pidieron a Fudo. Sin entrada = desconocido: faltan ítems o descuentos en la
 * respuesta (nunca se calcula con datos parciales) o Fudo no aceptó el `include`.
 */
function saleDiscounts(
  sales: readonly FudoSale[],
  discountsRead: ReadonlySet<number>,
  itemsById: ReadonlyMap<number, FudoItem>,
  discountsById: ReadonlyMap<number, FudoDiscount>,
): Map<number, SaleDiscount> {
  const out = new Map<number, SaleDiscount>();
  for (const sale of sales) {
    const discountIds = sale.discountIds ?? [];
    if (!discountsRead.has(sale.id) || (sale.itemIds.length === 0 && discountIds.length > 0)) continue;
    const items = sale.itemIds.map((id) => itemsById.get(id));
    const discounts = discountIds.map((id) => discountsById.get(id));
    if (items.some((i) => i === undefined) || discounts.some((d) => d === undefined)) continue;
    out.set(sale.id, computeSaleDiscount(items as FudoItem[], discounts as FudoDiscount[]));
  }
  return out;
}

/** Puntos de las ventas Finalizadas/anuladas de esta corrida. Un fallo se registra y no frena la sync: la próxima corrida lo reintenta. */
async function creditSalePoints(env: DbEnv, fudoOrderIds: number[]): Promise<number> {
  try {
    const { awarded, reversed } = await creditFudoSalePoints(env, fudoOrderIds);
    return (awarded + reversed) * 4;
  } catch (e: unknown) {
    console.error("[sales-sync] puntos de ventas de Fudo", e instanceof Error ? e.message : e);
    return 0;
  }
}

export async function syncCustomers(env: FudoEnv & DbEnv, dryRun = false): Promise<CustomersSyncSummary> {
  try {
    const customers = parseFudoCustomers(await listPublicResource(env, "customers", "sort=name"));
    const existing = await rest<ExistingClient[]>(env, "clients?select=id,name,phone,email,address,fudo_customer_id,user_id");
    const plan = planCustomersImport({ customers, existing });
    const updates = plan.updates.slice(0, MAX_CLIENT_UPDATES_PER_RUN);

    if (!dryRun) {
      for (const rows of chunk(plan.inserts, ID_BATCH)) {
        await rest(env, "clients?on_conflict=fudo_customer_id", { method: "POST", headers: MERGE_MIN, body: JSON.stringify(rows) });
      }
      for (const { id, ...patch } of updates) {
        await rest(env, `clients?id=eq.${id}`, { method: "PATCH", headers: { prefer: "return=minimal" }, body: JSON.stringify(patch) });
      }
      if (plan.inserts.length || updates.length) await logRun(env, "customers", plan.inserts.length, updates.length, null);
    }
    return { customersSeen: customers.length, clientsCreated: plan.inserts.length, clientsUpdated: updates.length, dryRun };
  } catch (e) {
    if (!dryRun) await logRun(env, "customers", 0, 0, e instanceof Error ? e.message : String(e));
    throw e;
  }
}
