import { createAdminClient } from "@/utils/db/admin";
import { isOff, isPortalVisible } from "@/lib/catalog/visibility";
import type { Database, OrderChannel, PaymentMethod } from "@/types/database";
import { buildItemsDesc, formatMoney, minutesSince, pointsForLines, REWARDS, type Reward } from "@/lib/orders";
import { getClientById, linkPointsToOrder, numberConfig, orderPointsKey, pointsRefundedForOrder, readConfig, refundRedeemedPoints, undoPointsDebit, writePoints } from "@/lib/orders-server";
import { applyReward, REDEEM_PREFIX, rewardNote } from "@/lib/rewards";
import { availableCredit, creditRefundedForOrder, linkCreditToOrder, orderCreditKey, refundCreditForOrder, undoCreditDebit, writeCredit } from "@/lib/credit-server";
import { getGateway } from "@/lib/payments/gateway";
import { refundPaymentForOrder } from "@/lib/payments/refunds";
import { loadDeliverySettings } from "@/lib/zones-server";
import { quoteDelivery } from "@/lib/zones";
import { fudoGatewayConfig, requestFudoSync } from "@/lib/fudo/gateway";
import { packEmpanadas } from "@/lib/agent/empanadas";
import { describeOptions, optionsKey, validateLineOptions, type LineOptionInput, type ResolvedOption } from "@/lib/order-options";
import type { Fulfillment } from "@/lib/fulfillment";
import { isMissingScheduledColumn, scheduleNote } from "@/lib/scheduling";
import { docenaConfigFrom, loadModifierCatalog, loadPackContext, PromoOptionsUnavailable, PROMO_OPTIONS_UNAVAILABLE, PROMO_OPTIONS_UNAVAILABLE_MESSAGE } from "@/lib/order-options-server";
import { unconfirmedOrderColumns, type AddressConfidence } from "@/lib/address-confidence";
import { isFudoPromo, promoScheduleFromConfig, promoShownNow, type PromoChannel } from "@/lib/promos-schedule";

/** Tope de `orders.notes` en la base. */
const NOTES_MAX = 300;
const NOTES_SEPARATOR = " · ";

type Db = ReturnType<typeof createAdminClient>;
type OrderRow = Database["public"]["Tables"]["orders"]["Row"];

/** Resultado de una operación de negocio: el mensaje es apto para mostrarle al cliente. */
export type Outcome<T> = { ok: true; value: T } | { ok: false; status: number; message: string; code?: string; total?: number };

const fail = (status: number, message: string, code?: string, total?: number): { ok: false; status: number; message: string; code?: string; total?: number } =>
  code ? { ok: false, status, message, code, ...(total !== undefined ? { total } : {}) } : { ok: false, status, message };

export const SCHEDULED_UNAVAILABLE = "scheduled_unavailable";
export const PROMO_UNAVAILABLE = "promo_unavailable";
export const TOTAL_CHANGED = "total_changed";
export const PICKUP_ONLY = "pickup_only";

export interface PriceOptions {
  /** Momento contra el que se valida el día y horario de las promos: el programado, si lo hay. Por defecto, ahora. */
  at?: Date;
  /** Canal de la programación de promos. Por defecto, el portal. */
  channel?: PromoChannel;
}

/** «A es solo para retirar por el local: no va con envío.» (plural si son varios). */
export function pickupOnlyMessage(names: readonly string[]): string {
  const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} y ${names.at(-1)}` : names[0];
  return names.length > 1 ? `${list} son solo para retirar por el local: no van con envío.` : `${list} es solo para retirar por el local: no va con envío.`;
}

/** Error interno de la base: al cliente un mensaje genérico; el detalle (sin datos del pedido) va al log. */
function internalFail(context: string, error: { message: string }, code?: string) {
  console.error(`[orders-create] ${context}`, error.message.slice(0, 200));
  return fail(500, "No pudimos procesar el pedido. Probá de nuevo en unos minutos.", code);
}

export interface OrderItemInput {
  productId: string;
  qty: number;
  /** Opciones elegidas (sabores de la docena, bebidas de una promo). `qty` por unidad de la línea. */
  options?: LineOptionInput[];
}

export interface DeliveryPoint {
  address: string;
  lat: number;
  lng: number;
}

export interface PricedOrder {
  lines: Array<{
    productId: string;
    name: string;
    qty: number;
    price: number;
    categoryId: string | null;
    /** Puntos por $100 propios del plato (`null` = hereda los de la categoría). */
    productRate: number | null;
    /** Puntos por $100 de la categoría (`null` = no da puntos). */
    categoryRate: number | null;
    /** Id del producto en Fudo (`products.fudo_id`). */
    fudoProductId: number | null;
    /** Opciones ya validadas contra el catálogo (con nombre y precio del servidor). Por unidad de la línea. */
    options?: ResolvedOption[];
    /** Unidades reales para los topes del bot: una docena cuenta como sus 12 empanadas. */
    units: number;
  }>;
  subtotal: number;
  fee: number;
  minOrder: number;
  zone: string | null;
  /** La dirección paga envío y existe una zona activa de envío gratis (para avisar el recargo). */
  freeZoneAvailable: boolean;
}

/**
 * Precios, cobertura y envío de un pedido. Todo se recalcula acá contra `products`,
 * las zonas y la configuración: ni el cliente web ni el agente de IA fijan montos.
 */
export async function priceOrder(
  db: Db,
  items: readonly OrderItemInput[],
  point: DeliveryPoint | null,
  opts: PriceOptions = {},
): Promise<Outcome<PricedOrder>> {
  const { config, zones, quoteOptions } = await loadDeliverySettings(db);

  if (config.modo_pausa === true || config.tienda_activa === false) {
    return fail(409, "El local no está tomando pedidos en este momento.", "closed");
  }

  // Retiro en el local (`point` null): sin zona, sin envío y sin pedido mínimo (el mínimo es de la zona).
  const pickupQuote = { covered: true as const, fee: 0, minOrder: 0, zone: null, freeZoneAvailable: false };
  const quote = point ? quoteDelivery(point, zones, quoteOptions) : pickupQuote;
  if (!quote.covered) return fail(400, quote.reason, "out_of_zone");

  // Las empanadas sueltas se empaquetan en docenas antes de cotizar (ver `packEmpanadas`).
  const firstIds = [...new Set(items.map((i) => i.productId))];
  const { data: firstProducts, error: firstError } = await db.from("products").select("*").in("id", firstIds);
  if (firstError) return internalFail("leyendo productos", firstError);
  const pack = await loadPackContext(db, config, firstProducts ?? []);
  const packed = packEmpanadas(items.map((i) => ({ product_id: i.productId, qty: i.qty, options: i.options })), pack);

  // Una línea por producto + opciones: dos docenas con distintos gustos no se pueden sumar.
  const qtyByLine = new Map<string, { productId: string; qty: number; options: LineOptionInput[] | undefined }>();
  for (const item of packed) {
    const key = `${item.product_id}|${optionsKey(item.options)}`;
    const cur = qtyByLine.get(key);
    qtyByLine.set(key, { productId: item.product_id, qty: (cur?.qty ?? 0) + item.qty, options: item.options });
  }

  const productIds = [...new Set([...qtyByLine.values()].map((l) => l.productId))];
  const { data: products, error } = productIds.every((id) => firstIds.includes(id))
    ? { data: firstProducts, error: null }
    : await db.from("products").select("*").in("id", productIds);
  if (error) return internalFail("leyendo productos", error);

  const categoryIds = [...new Set((products ?? []).flatMap((p) => (p.category_id ? [p.category_id] : [])))];
  const { data: categoryRows, error: categoryError } = categoryIds.length
    ? await db.from("categories").select("id, name, points_per_100").in("id", categoryIds)
    : { data: [], error: null };
  if (categoryError) return internalFail("leyendo categorías", categoryError);
  const categoryName = new Map((categoryRows ?? []).map((c) => [c.id, c.name]));
  const promoSchedule = promoScheduleFromConfig(config);
  const promoAt = opts.at ?? new Date();
  const promoChannel = opts.channel ?? "portal";
  const categoryRate = new Map((categoryRows ?? []).map((c) => [c.id, c.points_per_100 === null ? null : Number(c.points_per_100)]));

  const docena = docenaConfigFrom(config);
  const fudoIds = (products ?? []).flatMap((p) => (p.fudo_id != null ? [Number(p.fudo_id)] : []));
  let catalog;
  try {
    catalog = await loadModifierCatalog(db, fudoIds, { skipPromoGroups: docena ? new Set([docena.docenaFudoId]) : undefined });
  } catch (err) {
    if (!(err instanceof PromoOptionsUnavailable)) throw err;
    console.error("[orders-create] opciones de promos", err.message.slice(0, 200));
    return fail(503, PROMO_OPTIONS_UNAVAILABLE_MESSAGE, PROMO_OPTIONS_UNAVAILABLE);
  }
  // Opción de la docena → empanada suelta equivalente: así los gustos se cuentan junto a las sueltas en el reporte.
  const looseByOption = new Map([...(pack?.looseToOption ?? [])].map(([productId, optionId]) => [optionId, productId]));

  const lines: PricedOrder["lines"] = [];
  let subtotal = 0;
  for (const { productId, qty, options } of qtyByLine.values()) {
    const product = (products ?? []).find((p) => p.id === productId);
    const fudoId = product?.fudo_id != null ? Number(product.fudo_id) : null;
    const isDocena = docena !== null && fudoId !== null && fudoId === docena.docenaFudoId;
    // La docena está oculta del portal (se pide solo empaquetada o con gustos), pero sí tiene que estar activa.
    const visible = product ? (isDocena ? !isOff(product.is_active) : isPortalVisible(product)) : false;
    if (!product || !visible) return fail(400, "Un producto del carrito ya no está disponible.", "product_unavailable");
    // Solo rige la programación guardada: la heurística por nombre decide qué se destaca, no qué se puede pedir.
    if (isFudoPromo({ name: product.name, category: product.category_id && categoryName.get(product.category_id) }) && promoSchedule[product.id] && !promoShownNow(product, promoSchedule, promoChannel, promoAt)) {
      return fail(409, `${product.name} no está disponible en este día u horario.`, PROMO_UNAVAILABLE);
    }
    const checked = validateLineOptions(
      { productName: product.name, productFudoId: fudoId, isDocena, docenaUnits: docena?.docenaUnits ?? 0, options },
      catalog,
    );
    if (!checked.ok) return fail(400, checked.message);
    const price = Number(product.price) + checked.unitExtra;
    subtotal += price * qty;
    lines.push({
      productId,
      name: product.name,
      qty,
      price,
      categoryId: product.category_id ?? null,
      productRate: product.points_per_100 === null ? null : Number(product.points_per_100),
      categoryRate: (product.category_id && categoryRate.get(product.category_id)) || null,
      fudoProductId: fudoId,
      ...(checked.options.length > 0 ? { options: checked.options.map((o) => ({ ...o, productId: o.productId ?? looseByOption.get(o.option_id) ?? null })) } : {}),
      units: qty * (isDocena ? docena.docenaUnits : 1),
    });
  }

  // Solo el bot: el portal sigue vendiendo estos productos con envío (decisión del local). Sin la columna (migración 0049) no rige.
  if (point && promoChannel === "bot") {
    const pickupOnly = [...new Set(lines.filter((l) => products?.find((p) => p.id === l.productId)?.solo_retiro).map((l) => l.name))];
    if (pickupOnly.length > 0) return fail(409, pickupOnlyMessage(pickupOnly), PICKUP_ONLY);
  }
  if (subtotal < quote.minOrder) {
    return fail(400, `El pedido mínimo para tu zona es ${formatMoney(quote.minOrder)}.`, "min_order");
  }
  return { ok: true, value: { lines, subtotal, fee: quote.fee, minOrder: quote.minOrder, zone: quote.zone, freeZoneAvailable: quote.freeZoneAvailable } };
}

export interface NewDeliveryOrder {
  clientId: string;
  items: readonly OrderItemInput[];
  /** Dónde se entrega. `null` = retiro en el local. */
  address: DeliveryPoint | null;
  /** Confianza del punto de entrega (ya resuelta por el servidor). Ausente = no se sabe: sin aviso para el local. */
  addressConfidence?: AddressConfidence;
  /** Por defecto envío. Con `pickup` no se usa la dirección ni se cobra envío. */
  fulfillment?: Fulfillment;
  paymentMethod: PaymentMethod;
  notes?: string | null;
  /** Pedido programado: hora (ISO UTC) ya validada por quien llama. Ausente = lo antes posible. */
  scheduledFor?: string;
  channel: OrderChannel;
  /** Quién lo crea, para la bitácora (cliente | agente). */
  actor: string;
  /** Origen del pedido si no se armó en el canal (p. ej. «Pedido del sitio #57»): queda en la bitácora. */
  origin?: string;
  /** Total que el cliente vio y aceptó (ya con el canje): si el recálculo da otro monto, no se crea el pedido. */
  expectedTotal?: number;
  /** Recompensa de puntos a canjear en este pedido; los puntos se descuentan al crearlo. */
  rewardId?: string;
  /** El rechazo por puntos dice cuántos tiene el cliente y cuántos están reservados (el bot lo usa; el portal conserva su texto corto). */
  rewardDetail?: boolean;
}

export interface AppliedReward {
  reward: Reward;
  discount: number;
}

/** Código estable de un canje que no se puede aplicar (no alcanza, inexistente, falta el producto): el bot decide por él. */
export const REWARD_INVALID = "reward_invalid";

/**
 * Puntos comprometidos en canjes con pago online todavía pendiente: se cobran al aprobarse el pago,
 * así que mientras tanto no se pueden usar en otro pedido (si no, el mismo saldo pagaría dos canjes).
 */
export async function reservedPoints(db: Db, clientId: string): Promise<number> {
  const { data } = await db
    .from("payment_intents")
    .select("snapshot")
    .eq("client_id", clientId)
    .eq("status", "pending")
    .gt("expires_at", new Date().toISOString());
  return (data ?? []).reduce((sum, row) => {
    const reward = (row.snapshot as { reward?: { puntos?: unknown } | null } | null)?.reward;
    return sum + (typeof reward?.puntos === "number" ? reward.puntos : 0);
  }, 0);
}

/** Saldo del cliente, lo reservado en pagos online pendientes y lo que puede gastar ya (la diferencia). */
export async function pointsBalance(db: Db, clientId: string): Promise<{ total: number; reserved: number; available: number }> {
  const client = await getClientById(db, clientId);
  const total = client?.total_points ?? 0;
  const reserved = client ? await reservedPoints(db, clientId) : 0;
  return { total, reserved, available: Math.max(0, total - reserved) };
}

export async function availablePoints(db: Db, clientId: string): Promise<number> {
  return (await pointsBalance(db, clientId)).available;
}

function insufficientMessage(balance: { reserved: number; available: number }, cost: number): string {
  const reserved = balance.reserved > 0 ? ` (otros ${balance.reserved} están reservados en un pago de Mercado Pago que todavía no se acreditó)` : "";
  return `No te alcanzan los puntos para este canje: tenés ${balance.available} disponibles${reserved} y necesitás ${cost}.`;
}

/** Valida el canje contra el saldo disponible (sin lo reservado) y el contenido del pedido, y calcula cuánto descuenta. */
export async function resolveReward(
  db: Db,
  clientId: string,
  rewardId: string,
  priced: PricedOrder,
  opts: { detailed?: boolean } = {},
): Promise<Outcome<AppliedReward>> {
  const reward = REWARDS.find((r) => r.id === rewardId);
  if (!reward) return fail(400, "Recompensa inválida.", REWARD_INVALID);

  const balance = await pointsBalance(db, clientId);
  if (balance.available < reward.puntosRequeridos) {
    return fail(409, opts.detailed ? insufficientMessage(balance, reward.puntosRequeridos) : "No te alcanzan los puntos para este canje.", REWARD_INVALID);
  }

  const { data: categories } = await db.from("categories").select("id, name");
  const nameById = new Map((categories ?? []).map((c) => [String(c.id), String(c.name)]));
  const outcome = applyReward(
    reward,
    priced.lines.map((l) => ({ qty: l.qty, price: l.price, categoria: l.categoryId ? (nameById.get(l.categoryId) ?? null) : null })),
    priced.subtotal,
  );
  if (!outcome.ok) return fail(400, outcome.message, REWARD_INVALID);
  // Un canje que no descuenta nada (ej. bebida de $0) gastaría los puntos por nada.
  if (outcome.discount <= 0) return fail(400, "Este canje no descuenta nada en tu pedido.", REWARD_INVALID);
  return { ok: true, value: { reward, discount: outcome.discount } };
}

export interface OrderLine {
  productId: string;
  name: string;
  qty: number;
  /** Precio unitario con las opciones incluidas. */
  price: number;
  fudoProductId?: number | null;
  options?: ResolvedOption[];
}

/**
 * Pedido ya cotizado y validado, listo para insertarse. Es lo que guarda una intención de pago:
 * cuando el pago se aprueba se crea el pedido desde esta foto, sin volver a cotizar.
 */
export interface OrderSnapshot {
  clientId: string;
  itemsDesc: string;
  /** Líneas del pedido, para `order_items` y el envío a Fudo. Las intenciones de pago viejas no las traen. */
  lines?: OrderLine[];
  /** Lo que se cobra: ya con el saldo a favor descontado. */
  total: number;
  fee: number;
  /** Saldo a favor (pesos) que paga parte del pedido; ya está restado de `total`. Se debita al crear el pedido. */
  creditApplied?: number;
  /** Puntos que suma el pedido al entregarse, según los puntos de cada plato y categoría. */
  pointsEarned?: number;
  /** `null` = retiro en el local. */
  address: DeliveryPoint | null;
  /** Solo si la ubicación quedó sin confirmar (migración 0044). Ausente = verificada o no se sabe: no se escribe nada. */
  addressConfidence?: AddressConfidence;
  /** Ausente en las intenciones de pago viejas: es envío. */
  fulfillment?: Fulfillment;
  /** `null` cuando el saldo a favor cubre todo el pedido: no hay nada que cobrar. */
  paymentMethod: PaymentMethod | null;
  notes: string | null;
  /** Hora programada (ISO UTC); ausente = lo antes posible. */
  scheduledFor?: string;
  channel: OrderChannel;
  actor: string;
  /** Ver `NewDeliveryOrder.origin`. */
  origin?: string;
  /** Canje de puntos aplicado: se cobra al crear el pedido. */
  reward: { id: string; nombre: string; puntos: number } | null;
}

/** Cotiza el pedido: precios, cobertura, envío y canje. No escribe nada. */
export async function prepareDeliveryOrder(db: Db, input: NewDeliveryOrder): Promise<Outcome<OrderSnapshot>> {
  const pickup = input.fulfillment === "pickup";
  const priced = await priceOrder(db, input.items, pickup ? null : input.address, {
    ...(input.scheduledFor ? { at: new Date(input.scheduledFor) } : {}),
    channel: input.channel === "web" ? "portal" : "bot",
  });
  if (!priced.ok) return priced;
  const { lines, subtotal, fee } = priced.value;

  let applied: AppliedReward | null = null;
  if (input.rewardId) {
    const resolved = await resolveReward(db, input.clientId, input.rewardId, priced.value, { detailed: input.rewardDetail });
    if (!resolved.ok) return resolved;
    applied = resolved.value;
  }
  // El saldo a favor puede cubrir todo, envío incluido. Lo comprometido en pagos online pendientes no cuenta.
  const discount = applied?.discount ?? 0;
  const payable = subtotal - discount + fee;
  const creditApplied = Math.min(await availableCredit(db, input.clientId), payable);
  const total = payable - creditApplied;
  if (input.expectedTotal !== undefined && total !== input.expectedTotal) {
    return fail(409, "El precio cambió desde la cotización. Hay que volver a cotizar.", TOTAL_CHANGED, total);
  }
  // La hora programada va primera en las notas: así llega a la cocina, al detalle del pedido y a Fudo (que no tiene hora programada).
  // Solo las indicaciones del cliente se acotan (con lugar para la hora programada); las notas del sistema (canje,
  // saldo a favor) nunca se pierden y un pedido inmediato no se trunca como antes.
  const systemNotes = [
    input.scheduledFor ? scheduleNote(input.scheduledFor) : null,
    applied && rewardNote(applied.reward, applied.discount),
    total === 0 && (creditApplied > 0 || discount > 0)
      ? `Pagado con ${creditApplied > 0 && discount > 0 ? "canje de puntos y saldo a favor" : creditApplied > 0 ? "saldo a favor" : "canje de puntos"}`
      : null,
  ].filter((n): n is string => Boolean(n));
  const used = systemNotes.reduce((sum, n) => sum + n.length + NOTES_SEPARATOR.length, 0);
  const clientNotes = input.notes?.trim().slice(0, Math.max(0, NOTES_MAX - used)) || null;
  const [scheduleTag, ...rest] = input.scheduledFor ? systemNotes : [null, ...systemNotes];
  const notes = [scheduleTag, clientNotes, ...rest].filter(Boolean).join(NOTES_SEPARATOR);

  return {
    ok: true,
    value: {
      clientId: input.clientId,
      itemsDesc: buildItemsDesc(lines.map((l) => (l.options?.length ? { ...l, name: `${l.name} (${describeOptions(l.options)})` } : l))),
      lines: lines.map(({ productId, name, qty, price, fudoProductId, options }) => ({
        productId, name, qty, price, fudoProductId, ...(options ? { options } : {}),
      })),
      total,
      fee,
      ...(creditApplied > 0 ? { creditApplied } : {}),
      pointsEarned: pointsForLines(lines),
      address: pickup ? null : input.address,
      ...(!pickup && input.addressConfidence?.verified === false ? { addressConfidence: input.addressConfidence } : {}),
      ...(pickup ? { fulfillment: "pickup" as const } : {}),
      paymentMethod: total === 0 && (creditApplied > 0 || discount > 0) ? null : input.paymentMethod,
      notes: notes || null,
      ...(input.scheduledFor ? { scheduledFor: input.scheduledFor } : {}),
      channel: input.channel,
      actor: input.actor,
      ...(input.origin ? { origin: input.origin } : {}),
      reward: applied ? { id: applied.reward.id, nombre: applied.reward.nombre, puntos: applied.reward.puntosRequeridos } : null,
    },
  };
}

/** Fila de `order_items`. `fudo_options` es compatible con `LineOption` del gateway y suma el grupo y la opción de Fudo. */
const orderItemRow = (orderId: string) => (l: OrderLine) => ({
  order_id: orderId,
  product_id: l.productId,
  name: l.name,
  qty: l.qty,
  unit_price: l.price,
  fudo_product_id: l.fudoProductId ?? null,
  fudo_options: l.options?.length
    ? l.options.map((o) => ({
        qty: o.qty,
        name: o.name,
        product_id: o.productId ?? null,
        fudo_product_id: o.product_fudo_id,
        group_fudo_id: o.custom ? o.custom.nativeGroupFudoId : o.group_fudo_id,
        option_fudo_id: o.option_id,
        price: o.price,
        ...(o.custom ? { group_name: o.custom.groupName, ...(o.custom.nativeGroupFudoId === null ? { as_item: true } : {}) } : {}),
      }))
    : null,
  is_combo: false,
});

/**
 * Deshace los débitos de un pedido que NO llegó a crearse (saldo a favor y puntos): los devuelve y libera sus claves
 * para que un reintento con el mismo id debite de nuevo. Nunca toca nada si el pedido existe. Idempotente: sin débito no hace nada.
 */
export async function reverseUncreatedOrder(db: Db, orderId: string): Promise<boolean> {
  const { data: order, error } = await db.from("orders").select("id").eq("id", orderId).maybeSingle();
  if (error || order) return false;
  await undoCreditDebit(db, orderId);
  await undoPointsDebit(db, orderId);
  return true;
}

/**
 * Inserta el pedido de una cotización, cobra los puntos del canje y deja la bitácora.
 * `orderId` fija el id del pedido de antemano: si quien llama reintenta tras un fallo, los asientos de saldo y puntos
 * (con clave por pedido) no se duplican y puede comprobar si el pedido ya existe.
 */
export async function placeOrder(db: Db, snapshot: OrderSnapshot, event = "Recibidos", opts: { orderId?: string } = {}): Promise<Outcome<OrderRow>> {
  // El retiro no va por la API de integraciones de Fudo (solo delivery).
  const fudoSync = fudoGatewayConfig() !== null && snapshot.fulfillment !== "pickup";

  // El saldo a favor se debita ANTES de crear el pedido (un solo INSERT que el CHECK de la base frena si el saldo
  // ya no alcanza: nadie lo gasta dos veces) y queda atado al pedido por su id. Si el pedido no se crea, se devuelve.
  const orderId = opts.orderId ?? crypto.randomUUID();
  const creditApplied = snapshot.creditApplied ?? 0;
  if (creditApplied > 0) {
    const debit = await writeCredit(db, {
      clientId: snapshot.clientId,
      delta: -creditApplied,
      motivo: "compra",
      idempotencyKey: orderCreditKey(orderId),
      description: "Saldo a favor usado en un pedido",
    });
    if (debit === "insufficient") return fail(409, "Tu saldo a favor ya no alcanza para este pedido. Hay que volver a cotizar.", "credit_insufficient");
    if (debit !== "ok" && debit !== "duplicate") return fail(500, "No pudimos aplicar tu saldo a favor. Probá de nuevo.");
    // `duplicate` es un reintento del mismo pedido cuyo débito sigue vigente; si ya se devolvió, no es un débito.
    if (debit === "duplicate" && (await creditRefundedForOrder(db, orderId))) return fail(500, "No pudimos aplicar tu saldo a favor. Probá de nuevo.");
  }

  // Los puntos del canje se debitan en el mismo paso, antes del pedido: el CHECK de la base frena el segundo canje
  // simultáneo con el mismo saldo. Si falla, vuelve el saldo a favor; el débito se liga al pedido más abajo.
  if (snapshot.reward) {
    const points = await writePoints(db, {
      clientId: snapshot.clientId,
      delta: -snapshot.reward.puntos,
      description: `${REDEEM_PREFIX}${snapshot.reward.nombre}`,
      idempotencyKey: orderPointsKey(orderId),
    });
    const pointsLost = points === "duplicate" && (await pointsRefundedForOrder(db, orderId));
    if ((points !== "ok" && points !== "duplicate") || pointsLost) {
      if (creditApplied > 0) {
        await undoCreditDebit(db, orderId);
      }
      return points === "insufficient"
        ? fail(409, "No te alcanzan los puntos para este canje.", "points_insufficient")
        : fail(500, "No pudimos aplicar tus puntos. Probá de nuevo.");
    }
  }

  const { data: order, error } = await db
    .from("orders")
    .insert({
      id: orderId,
      client_id: snapshot.clientId,
      status: "Recibidos",
      items_desc: snapshot.itemsDesc,
      total: snapshot.total,
      delivery_fee: snapshot.fee,
      delivery_address: snapshot.address?.address ?? null,
      delivery_lat: snapshot.address?.lat ?? null,
      delivery_lng: snapshot.address?.lng ?? null,
      // Solo si quedó sin confirmar: un pedido normal no depende de que la migración 0044 esté aplicada.
      ...unconfirmedOrderColumns(snapshot.addressConfidence),
      // Solo se escribe en retiro: así un envío no depende de que la migración 0028 esté aplicada.
      ...(snapshot.fulfillment === "pickup" ? { fulfillment: "pickup" as const } : {}),
      payment_method: snapshot.paymentMethod,
      notes: snapshot.notes,
      // Solo si es programado: un pedido normal no depende de que la migración 0036 esté aplicada.
      ...(snapshot.scheduledFor ? { scheduled_for: snapshot.scheduledFor } : {}),
      channel: snapshot.channel,
      points_earned: snapshot.pointsEarned ?? null,
      fudo_sync_status: fudoSync ? "pending" : null,
      ...(creditApplied > 0 ? { credit_applied: creditApplied } : {}),
    })
    .select()
    .single();
  if (error) {
    if (creditApplied > 0) {
      await undoCreditDebit(db, orderId);
    }
    if (snapshot.reward) {
      await undoPointsDebit(db, orderId);
    }
    return internalFail("creando el pedido", error, isMissingScheduledColumn(error) ? SCHEDULED_UNAVAILABLE : undefined);
  }
  if (creditApplied > 0) await linkCreditToOrder(db, order.id);
  if (snapshot.reward) await linkPointsToOrder(db, order.id);

  const lines = snapshot.lines ?? [];
  if (lines.length > 0) {
    const { error: itemsError } = await db.from("order_items").insert(lines.map(orderItemRow(order.id)));
    // Sin líneas no se puede mandar a Fudo: queda en la bitácora para cargarlo a mano.
    if (itemsError) {
      await db.from("order_events").insert({ order_id: order.id, event: "order_items_error", actor: "sistema", detail: itemsError.message.slice(0, 200) });
    }
  }

  // La bitácora no debe tumbar el pedido ya creado.
  await db.from("order_events").insert({ order_id: order.id, event, actor: snapshot.actor });
  if (snapshot.origin) await db.from("order_events").insert({ order_id: order.id, event: "Origen", actor: snapshot.actor, detail: snapshot.origin });

  // Fudo no debe demorar ni tumbar el pedido: si el Worker no responde, su cron lo reintenta.
  // Un pedido programado NO se manda a Fudo ahora: el cron del gateway lo toma cuando falta `programados_aviso_min` para su hora.
  if (fudoSync && !snapshot.scheduledFor) await requestFudoSync(order.id);
  return { ok: true, value: order };
}

export async function createDeliveryOrder(db: Db, input: NewDeliveryOrder): Promise<Outcome<OrderRow>> {
  const prepared = await prepareDeliveryOrder(db, input);
  if (!prepared.ok) return prepared;
  return placeOrder(db, prepared.value);
}

/** El cliente solo cancela mientras el pedido siga "Recibidos" y dentro de la ventana configurada. */
export async function cancelOrderForClient(db: Db, orderId: string, clientId: string, actor: string): Promise<Outcome<OrderRow>> {
  const { data: order } = await db
    .from("orders")
    .select("id, status, created_at")
    .eq("id", orderId)
    .eq("client_id", clientId)
    .maybeSingle();
  if (!order) return fail(404, "Pedido no encontrado.");

  const cancelWindow = numberConfig(await readConfig(db), "cancelacion_min", 15);
  if (order.status !== "Recibidos") {
    return fail(
      409,
      order.status === "Finalizados"
        ? "El pedido ya fue entregado y no se puede cancelar."
        : order.status === "Cancelado"
          ? "El pedido ya está cancelado."
          : "El pedido ya está en preparación y no se puede cancelar.",
    );
  }
  if (minutesSince(order.created_at) > cancelWindow) {
    return fail(409, `Pasaron más de ${cancelWindow} minutos: ya no se puede cancelar.`);
  }

  // Condicional: si la cocina lo aceptó entre la lectura y este update, no se pisa el estado.
  const { data, error } = await db
    .from("orders")
    .update({ status: "Cancelado" })
    .eq("id", order.id)
    .eq("status", "Recibidos")
    .select()
    .maybeSingle();
  if (error) return internalFail("cancelando el pedido", error);
  if (!data) return fail(409, "El pedido ya cambió de estado y no se puede cancelar.");

  await db.from("order_events").insert({ order_id: order.id, event: "Cancelado", actor });
  await settleCancellation(db, order.id);
  return { ok: true, value: data };
}

/**
 * Lo que corresponde devolver cuando un pedido se cancela: puntos canjeados, saldo a favor usado y, si se pagó online, el pago.
 * `autoRefund: false` (pedido ya entregado y anulado después): el pago online NO se reembolsa solo; queda constancia en `order_events`
 * de que la devolución es manual.
 */
export async function settleCancellation(db: Db, orderId: string, opts: { autoRefund?: boolean } = {}): Promise<void> {
  await refundRedeemedPoints(db, orderId);
  await refundCreditForOrder(db, orderId);
  if (opts.autoRefund === false) {
    const { data } = await db.from("payment_intents").select("id").eq("order_id", orderId).eq("status", "approved").limit(1);
    if (data?.[0]) {
      await db.from("order_events").insert({
        order_id: orderId,
        event: "reembolso_manual",
        actor: "sistema",
        detail: "Pedido ya entregado y anulado en Fudo: devolver el pago a mano desde Mercado Pago.",
      });
    }
    return;
  }
  const refund = await refundPaymentForOrder(db, await getGateway(), orderId);
  if (refund.error) {
    await db.from("order_events").insert({ order_id: orderId, event: "reembolso_pendiente", actor: "sistema", detail: refund.error.slice(0, 200) });
  }
}

/**
 * Cancelación por el sistema (pago devuelto, contracargo o anulación en Fudo): no depende de la ventana del cliente.
 * `fromFinalized`: solo la anulación en Fudo de un pedido ya entregado lo pide; los demás usos nunca cancelan un «Finalizados».
 */
export async function cancelOrderBySystem(db: Db, orderId: string, actor: string, opts: { fromFinalized?: boolean } = {}): Promise<boolean> {
  const { data } = await db
    .from("orders")
    .update({ status: "Cancelado" })
    .eq("id", orderId)
    .in("status", opts.fromFinalized ? ["Recibidos", "En Preparación", "En Camino", "Finalizados"] : ["Recibidos", "En Preparación", "En Camino"])
    .select("id")
    .maybeSingle();
  if (!data) return false;
  await db.from("order_events").insert({ order_id: orderId, event: "Cancelado", actor });
  await refundRedeemedPoints(db, orderId);
  await refundCreditForOrder(db, orderId);
  return true;
}
