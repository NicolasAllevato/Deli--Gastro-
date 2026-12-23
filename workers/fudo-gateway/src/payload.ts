/** Armado del cuerpo de `POST /orders` de Fudo a partir de un pedido de Deli-Gastro. Sin I/O: se prueba solo. */

export interface OrderForFudo {
  id: string;
  total: number;
  delivery_fee: number;
  delivery_address: string | null;
  channel: string | null;
  /** `pickup` = retiro en el local: va como pedido para retirar, sin dirección ni envío. */
  fulfillment?: "delivery" | "pickup";
  payment_method: string | null;
  notes: string | null;
  client: { name: string; phone: string | null } | null;
  items: Array<{ product_id: string | null; name: string; qty: number; unit_price: number; fudo_options?: OptionForFudo[] | null }>;
}

/**
 * Opción elegida en una línea (sabor de la docena, bebida de una promo), tal como queda en `order_items.fudo_options`.
 * `qty` es por unidad de la línea; `price` es el precio de una unidad de la opción (el `unit_price` de la línea ya lo incluye).
 */
export interface OptionForFudo {
  qty: number;
  name?: string;
  /** Producto de Fudo del sabor o la bebida (→ subitem.productId). */
  fudo_product_id?: number | null;
  /** Grupo de modificadores de Fudo (→ subitem.productGroupId). */
  group_fudo_id?: number | null;
  price?: number | null;
  /**
   * Opción de un grupo propio de la promo (admin) cuyo producto NO está en un grupo de Fudo de esa promo: va como ítem
   * aparte a $0 (Fudo podría rechazar un subitem de un grupo ajeno). Sin esta marca, una opción sin grupo es un error.
   * SIN VERIFICAR contra Fudo real, igual que los subitems.
   */
  as_item?: boolean;
}

export interface FudoMaps {
  /** products.id (uuid) → id entero del producto en Fudo. */
  products: ReadonlyMap<string, number>;
  /** Efectivo | Tarjeta | Mercado Pago → id del medio de pago en Fudo. */
  payments: ReadonlyMap<string, number>;
}

export interface FudoOrderBody {
  order: {
    externalId: string;
    type: "delivery" | "pickup";
    typeOptions?: { address: string };
    items: Array<{ product: { id: number }; quantity: number; price: number; subitems?: FudoSubitem[] }>;
    customer?: { name: string; phone?: string };
    shippingCost?: number;
    discounts?: Array<{ amount: number }>;
    payment?: { total: number; paymentMethod?: { id: number } };
    comment?: string;
  };
}

/** `items[].subitems[]` del OpenAPI de Fudo. SIN VERIFICAR contra Fudo real hasta la prueba controlada (ENABLE_ORDERS): ver docs/FUDO_INTEGRACION.md. */
export interface FudoSubitem {
  productId: number;
  productGroupId: number;
  quantity: number;
  price: number;
}

export type BuildResult = { ok: true; body: FudoOrderBody } | { ok: false; reason: string };

const clip = (value: string, max: number): string => (value.length > max ? `${value.slice(0, max - 1)}…` : value);
const round2 = (n: number): number => Math.round(n * 100) / 100;

type FudoItem = FudoOrderBody["order"]["items"][number];

/** Opciones que viajan como ítem aparte a $0: con producto de Fudo, sin grupo y marcadas `as_item`. */
function separateOptions(options: OptionForFudo[] | null | undefined): Array<{ qty: number; productId: number; name: string }> {
  return (options ?? []).flatMap((o) =>
    o.as_item === true && o.group_fudo_id == null && o.fudo_product_id != null && o.qty > 0
      ? [{ qty: o.qty, productId: o.fudo_product_id, name: o.name?.trim() || "" }]
      : [],
  );
}

/** Opciones utilizables como subitem: con producto y grupo de Fudo y cantidad válida. */
function usableOptions(options: OptionForFudo[] | null | undefined): Array<Required<Pick<OptionForFudo, "qty">> & { productId: number; groupId: number; price: number }> {
  return (options ?? []).flatMap((o) =>
    o.fudo_product_id != null && o.group_fudo_id != null && o.qty > 0
      ? [{ qty: o.qty, productId: o.fudo_product_id, groupId: o.group_fudo_id, price: round2(o.price ?? 0) }]
      : [],
  );
}

/**
 * Una línea sin opciones es un item. Una línea CON opciones de un grupo de Fudo se expande en `qty` items de cantidad 1,
 * cada uno con sus subitems (cantidad = la de la opción por unidad): así no depende de si Fudo multiplica los subitems
 * por la cantidad del item. El precio del item es el base (el `unit_price` de la línea menos lo que suman las opciones).
 * Las opciones de un grupo propio de la promo que no están en un grupo de Fudo (`as_item`) van además como items aparte
 * a $0, con cantidad = por unidad × cantidad de la línea.
 */
function itemsFor(line: OrderForFudo["items"][number], fudoProductId: number): FudoItem[] {
  const separate = separateOptions(line.fudo_options).map(
    (o): FudoItem => ({ product: { id: o.productId }, quantity: o.qty * line.qty, price: 0 }),
  );
  const options = usableOptions(line.fudo_options);
  if (options.length === 0) return [{ product: { id: fudoProductId }, quantity: line.qty, price: round2(line.unit_price) }, ...separate];
  const extra = options.reduce((sum, o) => sum + o.price * o.qty, 0);
  const subitems: FudoSubitem[] = options.map((o) => ({ productId: o.productId, productGroupId: o.groupId, quantity: o.qty, price: o.price }));
  return [
    ...Array.from({ length: line.qty }, () => ({
      product: { id: fudoProductId },
      quantity: 1,
      price: round2(line.unit_price - extra),
      subitems: subitems.map((s) => ({ ...s })),
    })),
    ...separate,
  ];
}

/** A cocina: a qué promo pertenece cada ítem aparte (Fudo no los agrupa). «Promo X (x2): por unidad 6 Carne, 1 Coca». */
function promoNote(order: OrderForFudo): string {
  return order.items
    .flatMap((line) => {
      const separate = separateOptions(line.fudo_options);
      if (separate.length === 0) return [];
      const all = (line.fudo_options ?? []).filter((o) => o.qty > 0).map((o) => `${o.qty} ${o.name?.trim() || "?"}`);
      const label = /^promos?\b/i.test(line.name.trim()) ? line.name.trim() : `Promo ${line.name.trim()}`;
      return [`${label}${line.qty > 1 ? ` (x${line.qty})` : ""}: ${line.qty > 1 ? "por unidad " : ""}${all.join(", ")}`];
    })
    .join(" | ");
}

const COMMENT_MAX = 254;
/** Lo que sobra del comentario para la nota de promo; con menos que esto no vale la pena una nota cortada. */
const MIN_PROMO_NOTE = 24;

/**
 * Comentario del pedido (máx. 254): primero lo que escribió el cliente y el pago, y al final la nota de promo con lo que
 * sobre. Si no entra completa se corta o se omite: lo elegido viaja igual como items, la nota solo ayuda a cocina.
 */
export function buildComment(base: string, promo: string): string {
  const head = clip(base, COMMENT_MAX);
  if (!promo) return head;
  const room = COMMENT_MAX - (head ? head.length + 3 : 0);
  if (room < MIN_PROMO_NOTE) return head;
  return head ? `${head} · ${clip(promo, room)}` : clip(promo, room);
}

const originLabel = (channel: string | null | undefined): string => (channel === "whatsapp" ? "App Dely WhatsApp" : "App Dely Web");

/** Fudo muestra el `externalId` como «Origen» del pedido: lleva el canal delante del uuid. `orderIdFrom` lo deshace al volver en el webhook. */
export const externalIdFor = (order: Pick<OrderForFudo, "id" | "channel">): string => `${originLabel(order.channel)} ${order.id}`;

const TRAILING_UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const orderIdFrom = (externalId: string): string => externalId.trim().match(TRAILING_UUID)?.[0] ?? externalId;

export function buildFudoOrder(order: OrderForFudo, maps: FudoMaps): BuildResult {
  if (order.items.length === 0) return { ok: false, reason: "El pedido no tiene líneas guardadas (order_items)." };

  const unmapped = order.items.filter((i) => !i.product_id || !maps.products.has(i.product_id)).map((i) => i.name);
  if (unmapped.length > 0) return { ok: false, reason: `Productos sin mapear a Fudo: ${unmapped.join(", ")}` };

  const unmappedOptions = order.items.flatMap((i) =>
    (i.fudo_options ?? []).filter((o) => o.qty > 0 && (o.fudo_product_id == null || (o.group_fudo_id == null && o.as_item !== true))).map((o) => o.name?.trim() || "(sin nombre)"),
  );
  if (unmappedOptions.length > 0) return { ok: false, reason: `Opciones sin mapear a Fudo: ${[...new Set(unmappedOptions)].join(", ")}` };

  const pickup = order.fulfillment === "pickup";
  if (!pickup && !order.delivery_address?.trim()) return { ok: false, reason: "El pedido de delivery no tiene dirección." };

  const items = order.items.flatMap((i) => itemsFor(i, maps.products.get(i.product_id!)!));

  // El canje de puntos no viaja como línea: es la diferencia entre lo que suman las líneas + envío y el total cobrado.
  const subtotal = items.reduce(
    (sum, i) => sum + i.quantity * (i.price + (i.subitems ?? []).reduce((s, sub) => s + sub.price * sub.quantity, 0)),
    0,
  );
  const discount = round2(subtotal + order.delivery_fee - order.total);
  if (discount < -0.01) {
    return { ok: false, reason: `Los importes no cierran: el total (${order.total}) supera las líneas + envío (${round2(subtotal + order.delivery_fee)}).` };
  }

  const paymentId = order.payment_method ? maps.payments.get(order.payment_method) : undefined;
  const body: FudoOrderBody = {
    order: {
      externalId: externalIdFor(order),
      ...(pickup
        ? { type: "pickup" as const }
        : { type: "delivery" as const, typeOptions: { address: clip(order.delivery_address!.trim(), 254) } }),
      items,
      payment: { total: round2(order.total), ...(paymentId !== undefined ? { paymentMethod: { id: paymentId } } : {}) },
    },
  };
  if (order.client?.name.trim()) {
    body.order.customer = {
      name: clip(order.client.name.trim(), 90),
      ...(order.client.phone?.trim() ? { phone: clip(order.client.phone.trim(), 90) } : {}),
    };
  }
  if (!pickup && order.delivery_fee > 0) body.order.shippingCost = round2(order.delivery_fee);
  if (discount > 0) body.order.discounts = [{ amount: discount }];

  const comment = buildComment(
    [order.notes?.trim(), order.payment_method && paymentId === undefined ? `Pago: ${order.payment_method}` : null].filter(Boolean).join(" · "),
    promoNote(order),
  );
  if (comment) body.order.comment = comment;
  return { ok: true, body };
}

/** Webhook de Fudo: el formato del cuerpo no está documentado, así que se busca el evento y el pedido en los lugares probables. */
export interface ParsedWebhook {
  event: string | null;
  fudoOrderId: number | null;
  externalId: string | null;
}

type Obj = Record<string, unknown>;

const asRecord = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);

const pick = (...values: unknown[]): unknown => values.find((v) => v !== undefined && v !== null && v !== "");

const numericId = (v: unknown): number | null =>
  typeof v === "number" && Number.isInteger(v) && v > 0 ? v : typeof v === "string" && /^\d+$/.test(v) && Number(v) > 0 ? Number(v) : null;

const typeOf = (r: Obj): string => String(pick(r.type, r.resource, r.resourceType, r.kind) ?? "").toLowerCase();
const isOrderType = (t: string): boolean => t === "order" || t === "orders";

/** Recursos que son el pedido: los de tipo Order, lo anidado bajo `order`, y un único recurso sin tipo. */
function orderResources(resources: unknown): Obj[] {
  const list = Array.isArray(resources) ? resources : asRecord(resources) ? [resources] : [];
  const found: Obj[] = [];
  const untyped: Obj[] = [];
  for (const item of list) {
    const r = asRecord(item);
    if (!r) continue;
    if (asRecord(r.order)) found.push(r.order as Obj);
    const keyed = asRecord(r.Order) ?? asRecord(r.orders);
    if (keyed) found.push(keyed);
    // Objeto indexado por tipo: { order: {...} } ya cubierto arriba; { orders: [...] } trae una lista.
    for (const nested of Array.isArray(r.orders) ? r.orders : Array.isArray(r.Orders) ? r.Orders : []) {
      const n = asRecord(nested);
      if (n) found.push(n);
    }
    const t = typeOf(r);
    if (isOrderType(t)) found.push(r);
    else if (t === "" && !asRecord(r.order) && !keyed) untyped.push(r);
  }
  return found.length > 0 ? found : list.length === 1 ? untyped : [];
}

const attrs = (r: Obj): Obj => asRecord(r.attributes) ?? {};

export function parseFudoWebhook(json: unknown, eventHeader: string | null): ParsedWebhook {
  const root = asRecord(json) ?? {};
  const data = asRecord(root.data) ?? {};
  const order = asRecord(root.order) ?? asRecord(data.order) ?? {};
  const candidates = orderResources(root.resources ?? data.resources);
  const fromResources = candidates[0] ?? {};

  const event = pick(root.event, root.type, root.eventType, root.topic, root.name, data.event, data.name, eventHeader);
  // El id del recurso Order gana al `id` de la raíz, que puede ser el del propio evento.
  const id = pick(order.id, root.orderId, data.orderId, data.id, numericId(fromResources.id) ?? numericId(attrs(fromResources).id), root.id);
  const externalId = pick(order.externalId, root.externalId, data.externalId, fromResources.externalId, attrs(fromResources).externalId);

  return {
    event: typeof event === "string" ? event.trim().toUpperCase().replace(/_/g, "-") : null,
    fudoOrderId: numericId(id),
    externalId: typeof externalId === "string" ? orderIdFrom(externalId) : null,
  };
}

/** Valores que se pueden loguear tal cual: identifican el recurso y no son datos del cliente. */
const SAFE_VALUE_KEYS = new Set(["id", "type", "externalId"]);

/**
 * Forma de un cuerpo desconocido para el log: claves y tipos, sin datos personales. Solo `id`, `type` y `externalId` (en cualquier
 * nivel) y el `name` de la raíz (el evento) muestran su valor, recortado; el resto aparece como su tipo.
 */
export function describeWebhookShape(value: unknown, key = "", depth = 0): unknown {
  if (Array.isArray(value)) {
    return depth >= 4 ? `array(${value.length})` : { array: value.length, first: value.slice(0, 3).map((v) => describeWebhookShape(v, key, depth + 1)) };
  }
  const rec = asRecord(value);
  if (rec) {
    if (depth >= 4) return "object";
    return Object.fromEntries(Object.entries(rec).slice(0, 30).map(([k, v]) => [k, describeWebhookShape(v, k, depth + 1)]));
  }
  const showable = SAFE_VALUE_KEYS.has(key) || (key === "name" && depth === 1);
  if (showable && (typeof value === "string" || typeof value === "number")) return typeof value === "string" ? value.slice(0, 60) : value;
  return value === null ? "null" : typeof value;
}
