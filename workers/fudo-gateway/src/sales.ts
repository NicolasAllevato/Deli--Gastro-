/**
 * Ventas de Fudo -> pedidos de Deli-Gastro (`channel = 'fudo'`). Sin I/O: parseo de la API pública (JSON:API)
 * y plan de cambios. Solo se importan delivery y take away; el salón (EAT-IN) no es parte del tablero.
 * Reglas:
 *  - una venta se importa una sola vez (`orders.fudo_order_id` es único);
 *  - el estado solo avanza (nunca se retrocede lo que el admin movió en el tablero);
 *  - los pedidos que la app misma envió a Fudo no se tocan: su estado lo maneja la app.
 * Ver docs/FUDO_INTEGRACION.md.
 */

import type { SaleDiscount } from "./discounts.ts";
import { buildSaleLines, saleItemsDesc, type FudoCatalogIndex, type OrderLineInsert } from "./sale-lines.ts";
import type { CourierRef } from "../../../src/lib/courier-assign.ts";

export type BoardStatus = "Recibidos" | "En Preparación" | "En Camino" | "Finalizados" | "Cancelado";
export type FudoSaleType = "DELIVERY" | "TAKEAWAY" | "EAT-IN";

export interface FudoSale {
  id: number;
  createdAt: string;
  /** Cierre informado por Fudo, si lo manda. */
  closedAt: string | null;
  total: number;
  saleType: FudoSaleType;
  saleState: string;
  customerId: number | null;
  anon: { name: string | null; phone: string | null; address: string | null } | null;
  /** Cliente registrado de Fudo (entidad `Customer` de `included`): trae los datos que la venta no repite. */
  customer: { name: string | null; phone: string | null; address: string | null } | null;
  customerName: string | null;
  comment: string | null;
  itemIds: number[];
  paymentIds: number[];
  /** Descuentos de la venta (con `include=discounts`); sin el include no hay forma de saber si hubo. */
  discountIds?: number[];
}

/** Canal de venta de un pedido de Fudo. Fudo no lo informa: se deduce del medio de pago. */
export type FudoSource = "pedidosya" | "rappi" | "morfy" | "local";

/** PedidosYa / Rappi / Morfy según el nombre del medio de pago (`Online Pedidos Ya`, `Efectivo Rappi`…); si no, local. */
export function fudoSourceFromMethods(names: readonly string[]): FudoSource {
  const all = names.join(" ").toLowerCase().replace(/\s+/g, "");
  if (all.includes("pedidosya") || all.includes("peya")) return "pedidosya";
  if (all.includes("rappi")) return "rappi";
  if (all.includes("morfy")) return "morfy";
  return "local";
}

export interface FudoItem {
  id: number;
  productId: number | null;
  quantity: number;
  price: number;
  canceled: boolean;
  comment: string | null;
}

type Entry = Record<string, unknown>;
const isObject = (v: unknown): v is Entry => typeof v === "object" && v !== null && !Array.isArray(v);

function positiveInt(v: unknown): number | null {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : null;
}

function num(v: unknown): number {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : 0;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

function relId(e: Entry, name: string): number | null {
  const rel = isObject(e.relationships) ? e.relationships[name] : undefined;
  return isObject(rel) && isObject(rel.data) ? positiveInt(rel.data.id) : null;
}

function relIds(e: Entry, name: string): number[] {
  const rel = isObject(e.relationships) ? e.relationships[name] : undefined;
  const data = isObject(rel) ? rel.data : undefined;
  if (!Array.isArray(data)) return [];
  // Fudo devuelve las to-many como `[{id,type}]` o como `[{data:{id,type}}]` (ver auditoría de CRM-FRANKIE).
  return data
    .map((d) => (isObject(d) ? positiveInt(isObject(d.data) ? d.data.id : d.id) : null))
    .filter((n): n is number => n !== null);
}

const SALE_TYPES: readonly FudoSaleType[] = ["DELIVERY", "TAKEAWAY", "EAT-IN"];

/** Clientes de `included` (con `include=customer`): id → nombre, teléfono y dirección. */
function includedCustomers(raw: unknown): Map<number, NonNullable<FudoSale["customer"]>> {
  const out = new Map<number, NonNullable<FudoSale["customer"]>>();
  const included = isObject(raw) && Array.isArray(raw.included) ? raw.included : [];
  for (const e of included) {
    if (!isObject(e) || e.type !== "Customer" || !isObject(e.attributes)) continue;
    const id = positiveInt(e.id);
    if (id !== null) out.set(id, { name: str(e.attributes.name), phone: str(e.attributes.phone), address: str(e.attributes.address) });
  }
  return out;
}

export function parseFudoSales(raw: unknown): FudoSale[] {
  const list = isObject(raw) && Array.isArray(raw.data) ? raw.data : Array.isArray(raw) ? raw : [];
  const customers = includedCustomers(raw);
  const out: FudoSale[] = [];
  for (const e of list) {
    if (!isObject(e) || !isObject(e.attributes)) continue;
    const id = positiveInt(e.id);
    const a = e.attributes;
    const saleType = SALE_TYPES.find((t) => t === a.saleType);
    if (id === null || !saleType) continue;
    const anon = isObject(a.anonymousCustomer)
      ? { name: str(a.anonymousCustomer.name), phone: str(a.anonymousCustomer.phone), address: str(a.anonymousCustomer.address) }
      : null;
    const customerId = relId(e, "customer");
    out.push({
      id,
      createdAt: str(a.createdAt) ?? new Date().toISOString(),
      closedAt: str(a.closedAt),
      total: num(a.total),
      saleType,
      saleState: str(a.saleState) ?? "IN-COURSE",
      customerId,
      anon,
      customer: customerId !== null ? customers.get(customerId) ?? null : null,
      customerName: str(a.customerName),
      comment: str(a.comment),
      itemIds: relIds(e, "items"),
      paymentIds: relIds(e, "payments"),
      discountIds: relIds(e, "discounts"),
    });
  }
  return out;
}

/** Una venta por id: la paginación por offset de Fudo puede repetir una en el borde de dos páginas. */
export function uniqueSalesById<T extends { id: number }>(sales: readonly T[]): T[] {
  return [...new Map(sales.map((s) => [s.id, s])).values()];
}

/** `included` de Fudo: id de pago → id de medio de pago. */
export function paymentMethodIds(included: readonly unknown[]): Map<number, number> {
  const out = new Map<number, number>();
  for (const e of included) {
    if (!isObject(e) || e.type !== "Payment") continue;
    const id = positiveInt(e.id);
    const method = relId(e, "paymentMethod");
    if (id !== null && method !== null) out.set(id, method);
  }
  return out;
}

export interface FudoPaymentLine {
  name: string;
  amount: number;
}

export interface FudoPaymentRow {
  methodId: number;
  amount: number;
  canceled: boolean;
}

/** `included` de Fudo: id de pago → medio, monto y si fue anulado. */
export function parsePaymentRows(included: readonly unknown[]): Map<number, FudoPaymentRow> {
  const out = new Map<number, FudoPaymentRow>();
  for (const e of included) {
    if (!isObject(e) || e.type !== "Payment" || !isObject(e.attributes)) continue;
    const id = positiveInt(e.id);
    const methodId = relId(e, "paymentMethod");
    if (id !== null && methodId !== null) out.set(id, { methodId, amount: num(e.attributes.amount), canceled: e.attributes.canceled === true });
  }
  return out;
}

/** Pagos de una venta por nombre de medio: suma los repetidos y descarta los anulados y los de medio desconocido. */
export function salePaymentLines(
  paymentIds: readonly number[],
  rows: ReadonlyMap<number, FudoPaymentRow>,
  methodNames: ReadonlyMap<number, string>,
): FudoPaymentLine[] {
  const byName = new Map<string, number>();
  for (const id of paymentIds) {
    const row = rows.get(id);
    const name = row && !row.canceled ? methodNames.get(row.methodId) : undefined;
    if (row && name) byName.set(name, (byName.get(name) ?? 0) + row.amount);
  }
  return [...byName].map(([name, amount]) => ({ name, amount }));
}

/** `GET /payment-methods`: id → nombre. */
export function parsePaymentMethods(list: readonly unknown[]): Map<number, string> {
  const out = new Map<number, string>();
  for (const e of list) {
    if (!isObject(e) || !isObject(e.attributes)) continue;
    const id = positiveInt(e.id);
    const name = str(e.attributes.name);
    if (id !== null && name) out.set(id, name);
  }
  return out;
}

/** Respuesta de `GET /items/{id}` (o un elemento de una lista). */
export function parseFudoItem(raw: unknown): FudoItem | null {
  const e = isObject(raw) && isObject(raw.data) ? raw.data : raw;
  if (!isObject(e) || !isObject(e.attributes)) return null;
  const id = positiveInt(e.id);
  if (id === null) return null;
  const a = e.attributes;
  return {
    id,
    productId: relId(e, "product"),
    quantity: Math.max(1, Math.round(num(a.quantity) || 1)),
    price: num(a.price),
    canceled: a.canceled === true,
    comment: str(a.comment),
  };
}

/** Milisegundos de un instante ISO; sin zona horaria se lee como UTC. NaN si no es una fecha. */
export function instantMs(value: string | null | undefined): number {
  if (!value) return Number.NaN;
  const text = value.trim().replace(" ", "T");
  return Date.parse(/(Z|[+-]\d{2}(:?\d{2})?)$/i.test(text) ? text : `${text}Z`);
}

/** Clave de teléfono para emparejar: solo dígitos, los últimos 10 (iguala +54 9 11… con 11…). */
export function phoneKey(phone: string | null | undefined): string | null {
  const digits = (phone ?? "").replace(/\D/g, "");
  return digits.length >= 8 ? digits.slice(-10) : null;
}

/** Fudo guarda la dirección como string con un array JSON (`["calle","nro","extra","ciudad"]`). */
export function parseFudoAddress(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parts = JSON.parse(raw) as unknown;
    if (Array.isArray(parts)) {
      // Orden de Fudo: calle, número, extra (piso/depto), ciudad. Calle y número van juntos.
      const clean = parts.map((p) => (typeof p === "string" ? p.trim() : "")).map((p) => (p === "-" ? "" : p));
      const head = [clean[0], clean[1]].filter(Boolean).join(" ");
      const out = [head, ...clean.slice(2)].filter(Boolean).join(", ");
      return out || null;
    }
  } catch {
    // No era JSON: se usa tal cual.
  }
  return raw.trim() && raw.trim() !== "-" ? raw.trim() : null;
}

export function mapSaleState(state: string): BoardStatus {
  switch (state) {
    case "PAYMENT-PROCESS":
    case "READY-TO-DELIVER":
      return "En Preparación";
    case "DELIVERY-SENT":
      return "En Camino";
    case "CLOSED":
      return "Finalizados";
    case "CANCELED":
      return "Cancelado";
    default:
      return "Recibidos";
  }
}

const RANK: Record<BoardStatus, number> = { Recibidos: 0, "En Preparación": 1, "En Camino": 2, Finalizados: 3, Cancelado: 3 };

/** Próximo estado: solo avanza; lo terminado (Finalizados/Cancelado) no cambia. */
export function nextStatus(current: BoardStatus, target: BoardStatus): BoardStatus {
  if (current === "Finalizados" || current === "Cancelado") return current;
  if (target === "Cancelado") return "Cancelado";
  return RANK[target] > RANK[current] ? target : current;
}

/** Rango explícito para importar ventas viejas (backfill). Máximo `MAX_RANGE_DAYS` por corrida. */
export interface SalesRange {
  from: Date;
  to: Date;
}
export const MAX_RANGE_DAYS = 7;

/** Lee `from`/`to` (ISO) de la query. `null` si no vienen; lanza si son inválidos o el rango es muy largo. */
export function parseSalesRange(params: URLSearchParams): SalesRange | null {
  const rawFrom = params.get("from");
  const rawTo = params.get("to");
  if (!rawFrom && !rawTo) return null;
  const from = new Date(rawFrom ?? "");
  const to = new Date(rawTo ?? "");
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) throw new Error("from/to inválidos (ISO 8601).");
  if (to <= from) throw new Error("to tiene que ser posterior a from.");
  if (to.getTime() - from.getTime() > MAX_RANGE_DAYS * 86_400_000) throw new Error(`El rango no puede pasar de ${MAX_RANGE_DAYS} días.`);
  return { from, to };
}

export type { OrderLineInsert } from "./sale-lines.ts";

export interface SaleOrderInsert {
  fudo_order_id: number;
  channel: "fudo";
  status: BoardStatus;
  total: number;
  items_desc: string;
  delivery_address: string | null;
  notes: string | null;
  created_at: string;
  delivered_at: string | null;
  fudo_sale_type: FudoSaleType;
  fudo_sale_state: string;
  client_id: string | null;
  customer_name: string | null;
  fudo_source: FudoSource;
  fudo_payment: string | null;
  fudo_payments: FudoPaymentLine[] | null;
  /** Descuento de la venta en pesos (el total ya lo trae aplicado) y su etiqueta («20 %»). */
  discount: number;
  discount_label: string | null;
  /** Solo si Fudo ya la marca "Enviado" y hay un único repartidor habilitado hoy; siempre va junto con `courier_user_id`. */
  courier_name?: string;
  courier_user_id?: string;
  lines: OrderLineInsert[];
}

export interface SaleOrderUpdate {
  id: string;
  status: BoardStatus;
  fudo_sale_state: string;
  /** Solo si cambió: una venta abierta puede sumar ítems después de importarse. */
  total?: number;
  /** Solo si cambió el descuento (nunca se escribe un 0 sin saberlo: ver `discountBySale`). */
  discount?: number;
  discount_label?: string | null;
  /** Solo al detectar el cambio: la marca queda con la hora en que se vio, no se pisa después. */
  ready_at?: string;
  picked_up_at?: string;
  delivered_at?: string;
}

export interface ExistingOrder {
  id: string;
  fudo_order_id: number;
  channel: string;
  status: string;
  fudo_sale_state: string | null;
  client_id?: string | null;
  fudo_source?: string | null;
  fudo_payments?: unknown;
  total?: number | string | null;
  discount?: number | string | null;
  discount_label?: string | null;
  picked_up_at?: string | null;
  courier_name?: string | null;
  courier_user_id?: string | null;
  customer_name?: string | null;
  delivery_address?: string | null;
}

/** Completa canal, nombre y medio de pago en pedidos importados antes de que existieran esas columnas. */
export interface SaleOrderEnrich {
  id: string;
  fudo_source: FudoSource;
  customer_name: string | null;
  fudo_payment: string | null;
}

/** Pedidos ya importados sin cliente que ahora se pueden vincular, agrupados por cliente. */
export interface ClientRelink {
  client_id: string;
  orderIds: string[];
}

/** Nombre y dirección que faltaban en un pedido ya importado y que Fudo ahora informa. */
export interface OrderDetailFill {
  id: string;
  customer_name?: string;
  delivery_address?: string;
}

/**
 * Pedido ya importado vinculado a un cliente anónimo «Sin nombre · …» cuyo nombre ahora se conoce:
 * pasa al cliente real (si Fudo lo trae) o al anónimo con ese nombre.
 */
export interface AnonRelink {
  id: string;
  from_client_id: string;
  to_client_id: string | null;
  customer_name: string | null;
  fudo_sale_type: FudoSaleType;
  fudo_source: FudoSource;
}

export interface SalesPlanInput {
  sales: FudoSale[];
  itemsBySale: ReadonlyMap<number, FudoItem[]>;
  productsByFudoId: ReadonlyMap<number, { id: string; name: string }>;
  /** Catálogo de Fudo (nombres y categoría de opciones): para productos sin mapear, genéricos y opciones. */
  catalog?: FudoCatalogIndex;
  existing: ExistingOrder[];
  clientsByFudoId: ReadonlyMap<number, string>;
  clientsByPhone: ReadonlyMap<string, string>;
  /**
   * Teléfono → cuenta con el teléfono VERIFICADO por la vinculación del WhatsApp (cuenta única). Gana a la ficha de Fudo y a la ficha suelta,
   * pero solo para ventas creadas desde la verificación (`verifiedSince`): las anteriores no se le atribuyen, ni al importarlas ni al
   * completar el cliente de las ya guardadas. Un pedido que ya tiene cliente nunca se reasigna.
   */
  clientsByVerifiedPhone?: ReadonlyMap<string, string>;
  /** Cuenta verificada → `phone_verified_at`. Toda venta atribuida a una de estas cuentas tiene que ser de esa fecha o posterior. */
  verifiedSince?: ReadonlyMap<string, string>;
  /** Nombres de los medios de pago de cada venta (id de venta → nombres). */
  paymentNamesBySale?: ReadonlyMap<number, string[]>;
  /** Dirección guardada de cada cliente de la app: las ventas de clientes registrados no traen dirección propia. */
  clientAddressById?: ReadonlyMap<string, string>;
  /** Ids de los clientes anónimos: un pedido vinculado a uno sin nombre se re-vincula cuando Fudo informa el nombre. */
  anonymousClientIds?: ReadonlySet<string>;
  /**
   * Descuento de cada venta. Sin entrada = no se pudo leer (Fudo rechazó `discounts`): el pedido nuevo entra sin descuento
   * y uno guardado no se toca (desconocido no es cero).
   */
  discountBySale?: ReadonlyMap<number, SaleDiscount>;
  /** Pagos de cada venta con su monto. */
  paymentLinesBySale?: ReadonlyMap<number, FudoPaymentLine[]>;
  /** Hora de esta corrida (ISO), para fechar los cambios de estado detectados. */
  now?: string;
  /** Único repartidor habilitado hoy: recibe solo los deliveries que Fudo marca "Enviado". */
  soleCourier?: CourierRef | null;
  /**
   * Modo automático (`courier_assign_mode`): elige repartidor para cada delivery recién "Enviado". Tiene
   * prioridad sobre `soleCourier` y se llama solo cuando de verdad hay que asignar.
   */
  assignCourier?: () => CourierRef | null;
  /** Ventas que la app creó en Fudo (`orders.fudo_sale_id`): ya tienen su pedido y no se importan de nuevo. */
  ownSaleIds?: ReadonlySet<number>;
}

export interface SalesPlan {
  inserts: SaleOrderInsert[];
  updates: SaleOrderUpdate[];
  relinks: ClientRelink[];
  detailFills: OrderDetailFill[];
  anonRelinks: AnonRelink[];
  enrich: SaleOrderEnrich[];
  /** Pedidos ya importados a los que les falta el detalle de pagos. */
  paymentFills: Array<{ id: string; fudo_payments: FudoPaymentLine[] }>;
  /** Deliveries recién "Enviado" sin repartidor: se asignan solo si siguen sin uno (PATCH condicional). */
  autoAssign: Array<{ id: string; courier_name: string; courier_user_id: string }>;
}

const NOTES_MAX = 300;

/** Nombre del cliente de la venta: el anónimo, el escrito a mano o el cliente registrado de Fudo. */
export function saleCustomerName(sale: FudoSale): string | null {
  return sale.anon?.name ?? sale.customerName ?? sale.customer?.name ?? null;
}

function saleAddress(sale: FudoSale): string | null {
  return parseFudoAddress(sale.anon?.address) ?? parseFudoAddress(sale.customer?.address);
}

function saleMeta(sale: FudoSale, input: SalesPlanInput): Omit<SaleOrderEnrich, "id"> {
  const names = input.paymentNamesBySale?.get(sale.id) ?? [];
  const customer = saleCustomerName(sale);
  return {
    fudo_source: fudoSourceFromMethods(names),
    customer_name: customer ? customer.slice(0, 120) : null,
    fudo_payment: names.length ? [...new Set(names)].join(" + ").slice(0, 80) : null,
  };
}

/** Teléfono → cuenta con teléfono verificado (phone_verified_at). Sin cuenta, no entra. */
export function clientsByVerifiedPhone(clients: ReadonlyArray<{ id: string; phone: string | null; phone_digits?: string | null }>): Map<string, string> {
  const byPhone = new Map<string, string>();
  for (const c of clients) {
    const key = phoneKey(c.phone_digits ?? c.phone);
    if (key && !byPhone.has(key)) byPhone.set(key, c.id);
  }
  return byPhone;
}

/**
 * Teléfono → ficha para atribuir ventas. Solo fichas sin cuenta web: el teléfono de una cuenta no está verificado
 * (cualquiera puede registrarse con el de otra persona), así que no puede quedarse con sus ventas de Fudo.
 */
export function clientsByUnownedPhone(clients: ReadonlyArray<{ id: string; phone: string | null; user_id?: string | null }>): Map<string, string> {
  const byPhone = new Map<string, string>();
  for (const c of clients) {
    const key = phoneKey(c.phone);
    if (key && c.user_id == null && !byPhone.has(key)) byPhone.set(key, c.id);
  }
  return byPhone;
}

/**
 * `clientsByFudoId` solo con fichas que pueden recibir ventas de Fudo: las sin cuenta web o con el teléfono verificado.
 * Una cuenta sin verificar con `fudo_customer_id` ajeno (cualquiera se registra con el cliente de otro) queda afuera.
 */
export function clientsByAttributableFudoId(
  clients: ReadonlyArray<{ id: string; fudo_customer_id: number | null; user_id?: string | null }>,
  verifiedIds: ReadonlySet<string>,
): Map<number, string> {
  const byFudoId = new Map<number, string>();
  for (const c of clients) {
    if (c.fudo_customer_id !== null && (c.user_id == null || verifiedIds.has(c.id))) byFudoId.set(c.fudo_customer_id, c.id);
  }
  return byFudoId;
}

/** Una cuenta verificada solo recibe ventas creadas desde su verificación; las demás fichas, cualquiera. */
function canReceive(clientId: string, sale: FudoSale, input: SalesPlanInput): boolean {
  const since = input.verifiedSince?.get(clientId);
  if (since === undefined) return true;
  const verified = instantMs(since);
  const created = instantMs(sale.createdAt);
  return Number.isFinite(verified) && Number.isFinite(created) && created >= verified;
}

function clientFor(sale: FudoSale, input: SalesPlanInput): string | null {
  const key = phoneKey(sale.anon?.phone ?? sale.customer?.phone);
  const candidates = [
    key ? input.clientsByVerifiedPhone?.get(key) : undefined,
    sale.customerId !== null ? input.clientsByFudoId.get(sale.customerId) : undefined,
    key ? input.clientsByPhone.get(key) : undefined,
  ];
  return candidates.find((id): id is string => id !== undefined && canReceive(id, sale, input)) ?? null;
}


const READY_STATES: readonly string[] = ["READY-TO-DELIVER", "DELIVERY-SENT"];

/** Marcas de tiempo del cambio de estado recién detectado. */
function stageStamps(sale: FudoSale, existing: ExistingOrder, status: BoardStatus, now: string): Pick<SaleOrderUpdate, "ready_at" | "picked_up_at" | "delivered_at"> {
  const stamps: Pick<SaleOrderUpdate, "ready_at" | "picked_up_at" | "delivered_at"> = {};
  if (READY_STATES.includes(sale.saleState) && !READY_STATES.includes(existing.fudo_sale_state ?? "")) stamps.ready_at = now;
  // «Enviado» en Fudo es la salida. Si el repartidor ya la marcó en la app, esa es la buena.
  if (sale.saleState === "DELIVERY-SENT" && existing.fudo_sale_state !== "DELIVERY-SENT" && !existing.picked_up_at) stamps.picked_up_at = now;
  if (status === "Finalizados" && existing.status !== "Finalizados") stamps.delivered_at = sale.closedAt ?? now;
  return stamps;
}

/** Repartidor para un delivery que sale: el del modo automático o, si no, el único habilitado. */
function courierFor(input: SalesPlanInput): CourierRef | null {
  return input.assignCourier ? input.assignCourier() : input.soleCourier ?? null;
}

function withCourier(courier: CourierRef | null): { courier_name?: string; courier_user_id?: string } {
  return courier ? { courier_name: courier.name, courier_user_id: courier.userId } : {};
}

const blank = (v: string | null | undefined): boolean => !v || !v.trim();

/** Completa nombre y dirección vacíos de un pedido ya importado (nunca pisa uno cargado) y suelta el cliente anónimo sin nombre. */
function planDetailFill(plan: SalesPlan, existing: ExistingOrder, sale: FudoSale, input: SalesPlanInput): void {
  const name = saleCustomerName(sale)?.slice(0, 120) ?? null;
  const address = sale.saleType === "DELIVERY" ? saleAddress(sale) : null;
  const fill: OrderDetailFill = {
    id: existing.id,
    ...(blank(existing.customer_name) && name && existing.fudo_source !== null ? { customer_name: name } : {}),
    ...(existing.delivery_address !== undefined && blank(existing.delivery_address) && address ? { delivery_address: address } : {}),
  };
  if (fill.customer_name || fill.delivery_address) plan.detailFills.push(fill);

  const onAnonymous = existing.client_id != null && input.anonymousClientIds?.has(existing.client_id);
  const gotName = blank(existing.customer_name) && name !== null;
  const realClient = onAnonymous ? clientFor(sale, input) : null;
  if (onAnonymous && existing.client_id && (gotName || realClient)) {
    plan.anonRelinks.push({
      id: existing.id,
      from_client_id: existing.client_id,
      to_client_id: realClient,
      customer_name: gotName ? name : existing.customer_name ?? null,
      fudo_sale_type: sale.saleType,
      fudo_source: (existing.fudo_source as FudoSource | null) ?? saleMeta(sale, input).fudo_source,
    });
  }
}

export function planSalesImport(input: SalesPlanInput): SalesPlan {
  const now = input.now ?? new Date().toISOString();
  const plan: SalesPlan = { inserts: [], updates: [], relinks: [], detailFills: [], anonRelinks: [], enrich: [], paymentFills: [], autoAssign: [] };
  const byFudoId = new Map(input.existing.map((o) => [o.fudo_order_id, o]));
  const relinks = new Map<string, string[]>();

  for (const sale of input.sales) {
    const target = mapSaleState(sale.saleState);
    const existing = byFudoId.get(sale.id);

    if (sale.saleType === "EAT-IN") {
      // El salón no se importa. Una venta ya importada como delivery/take away que después pasó a salón solo sigue su estado:
      // su total y sus líneas ahora son los de la mesa y no se tocan.
      if (existing?.channel === "fudo") {
        const status = target === "Cancelado" ? "Cancelado" : nextStatus(existing.status as BoardStatus, target);
        if (status !== existing.status || sale.saleState !== existing.fudo_sale_state) {
          plan.updates.push({ id: existing.id, status, fudo_sale_state: sale.saleState, ...stageStamps(sale, existing, status, now) });
        }
      }
      continue;
    }

    if (existing) {
      // Un pedido que la app envió a Fudo vuelve en el listado: su estado lo maneja la app, no se toca.
      if (existing.channel !== "fudo") continue;
      // La anulación en Fudo gana aunque el pedido ya estuviera «Finalizados»: una venta anulada no cuenta como venta.
      const status = target === "Cancelado" ? "Cancelado" : nextStatus(existing.status as BoardStatus, target);
      // Una venta anulada conserva el último total conocido. Sin dato previo no se compara.
      const totalChanged = sale.saleState !== "CANCELED" && existing.total != null && Math.abs(Number(existing.total) - sale.total) >= 0.01;
      const knownDiscount = input.discountBySale?.get(sale.id);
      const discountChanged =
        sale.saleState !== "CANCELED" && knownDiscount !== undefined &&
        (Math.round(Number(existing.discount ?? 0) * 100) !== Math.round(knownDiscount.discount * 100) || (existing.discount_label ?? null) !== knownDiscount.label);
      if (status !== existing.status || sale.saleState !== existing.fudo_sale_state || totalChanged || discountChanged) {
        plan.updates.push({
          id: existing.id, status, fudo_sale_state: sale.saleState, ...stageStamps(sale, existing, status, now),
          ...(totalChanged ? { total: sale.total } : {}),
          ...(discountChanged && knownDiscount ? { discount: knownDiscount.discount, discount_label: knownDiscount.label } : {}),
        });
      }
      // En una venta ya registrada la auto-asignación ocurre al detectar la transición a «Enviado» (una venta nueva que ya llega
      // DELIVERY-SENT se asigna al insertarla); no es retroactiva: si el
      // repartidor se habilita después de ese momento, el pedido ya enviado queda sin asignar (decisión de producto).
      const justSent = sale.saleType === "DELIVERY" && sale.saleState === "DELIVERY-SENT" && existing.fudo_sale_state !== "DELIVERY-SENT";
      if (justSent && !existing.courier_name && !existing.courier_user_id && status === "En Camino") {
        const courier = courierFor(input);
        if (courier) plan.autoAssign.push({ id: existing.id, courier_name: courier.name, courier_user_id: courier.userId });
      }
      // Solo se completa un cliente faltante; nunca se pisa uno ya asignado.
      const relinkTo = existing.client_id === null ? clientFor(sale, input) : null;
      if (relinkTo) relinks.set(relinkTo, [...(relinks.get(relinkTo) ?? []), existing.id]);
      planDetailFill(plan, existing, sale, input);
      // Pedidos importados antes de tener canal: se completan canal, nombre y medio de pago una vez.
      if (existing.fudo_source === null && input.paymentNamesBySale) plan.enrich.push({ id: existing.id, ...saleMeta(sale, input) });
      const paymentLines = input.paymentLinesBySale?.get(sale.id);
      if (existing.fudo_payments === null && paymentLines?.length) plan.paymentFills.push({ id: existing.id, fudo_payments: paymentLines });
      continue;
    }

    if (input.ownSaleIds?.has(sale.id)) continue;
    const lines = buildSaleLines(input.itemsBySale.get(sale.id) ?? [], input.productsByFudoId, input.catalog);
    const clientId = clientFor(sale, input);
    const notes = [saleCustomerName(sale), sale.anon?.phone ?? sale.customer?.phone, sale.comment].filter(Boolean).join(" · ");

    plan.inserts.push({
      fudo_order_id: sale.id,
      channel: "fudo",
      status: target,
      total: sale.total,
      items_desc: lines.length ? saleItemsDesc(lines) : `Venta Fudo #${sale.id}`,
      delivery_address: sale.saleType === "DELIVERY" ? saleAddress(sale) ?? (clientId ? input.clientAddressById?.get(clientId) ?? null : null) : null,
      notes: notes ? notes.slice(0, NOTES_MAX) : null,
      created_at: sale.createdAt,
      // Una venta que ya llega cerrada solo tiene hora de cierre si Fudo la informa: no se inventa.
      delivered_at: target === "Finalizados" ? sale.closedAt : null,
      fudo_sale_type: sale.saleType,
      fudo_sale_state: sale.saleState,
      client_id: clientId,
      ...saleMeta(sale, input),
      discount: input.discountBySale?.get(sale.id)?.discount ?? 0,
      discount_label: input.discountBySale?.get(sale.id)?.label ?? null,
      // Sin pagos todavía (venta abierta) queda null, para completarlo cuando se cobre.
      fudo_payments: input.paymentLinesBySale?.get(sale.id)?.length ? input.paymentLinesBySale.get(sale.id) ?? null : null,
      ...withCourier(sale.saleType === "DELIVERY" && sale.saleState === "DELIVERY-SENT" ? courierFor(input) : null),
      lines,
    });
  }
  return { ...plan, relinks: [...relinks].map(([client_id, orderIds]) => ({ client_id, orderIds })) };
}
