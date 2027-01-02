import type { createAdminClient } from "@/utils/db/admin";
import type { Database, Json } from "@/types/database";
import { isDemoMode } from "@/lib/demo/mode";
import { geocodeAddress, type GeocodeResult } from "@/lib/geocode";
import { chooseGeocodeMatch } from "@/lib/geocode-match";
import { minutesSince, pointsForLines, type PAYMENT_METHODS } from "@/lib/orders";
import { availableCredit } from "@/lib/credit-server";
import { cancelOrderForClient, createDeliveryOrder, priceOrder, resolveReward, type AppliedReward } from "@/lib/orders-create";
import { getGateway, type PaymentGateway } from "@/lib/payments/gateway";
import { loadAvailableMethods } from "@/lib/payments/available-methods";
import { methodRejection, type CheckoutMethod } from "@/lib/payments/methods";
import { cancelPendingIntent, latestPendingIntent, startOnlinePayment } from "@/lib/payments/intents";
import { SAMPLE_ADDRESSES } from "@/lib/restaurant";
import { ensureClientForConversation } from "@/lib/whatsapp/clients";
import { deliveryReachKm } from "@/lib/delivery-area";
import { loadDeliverySettings } from "@/lib/zones-server";
import { updateConversationState } from "./conversation-state.ts";
import { cleanOrderName } from "../customer-name.ts";
import { draftTotal, mayConfirm, parseDraft, withDraft, type OrderDraft } from "./draft.ts";
import { pointsAccess, type RelinkTarget } from "./points-account.ts";
import type { Fulfillment } from "@/lib/fulfillment";
import { describeScheduleInline, isOpenDayToday, isOpenNow } from "./hours.ts";
import { splitAddressExtra } from "../address-extra.ts";
import { loadAgentSettings } from "./settings.ts";
import { describeScheduled, mercadoPagoLeadMin, validateSchedule } from "../scheduling.ts";

/**
 * Acciones de pedido del agente (cotizar, confirmar, cancelar, estado, datos del cliente).
 * Son funciones de dominio sin dependencia del SDK de herramientas ni de zod: las valida y
 * adapta quien las llama (hoy `tools.ts`; mañana el Worker vía endpoints internos).
 */

type Db = ReturnType<typeof createAdminClient>;
type Conversation = Database["public"]["Tables"]["wa_conversations"]["Row"];
export type OrderPaymentMethod = (typeof PAYMENT_METHODS)[number];

const HISTORY_ORDERS = 3;

/** Lo que las acciones necesitan del entorno. Los campos opcionales existen para poder inyectarlos en tests. */
export interface OrderActionDeps {
  db: Db;
  /** Conversación ya cargada (agente en Next). Alternativa a `conversationId`. */
  conversation?: Conversation;
  /** Solo el id: la conversación se carga de la base en cada acción (endpoints internos del bot). */
  conversationId?: string;
  /** Quién actúa en la bitácora de pedidos. Por defecto `agente`; los endpoints del bot pasan `bot`. */
  actor?: string;
  /** Mensaje entrante que se está respondiendo (para la guardia de confirmación). */
  messageId: string;
  /** Reloj inyectable. Por defecto, la hora actual. */
  now?: () => Date;
  /** Búsqueda de direcciones. Por defecto: ejemplos en demo, geocodificador real si no. */
  geocode?: (address: string, local: Parameters<typeof geocodeAddress>[1]) => Promise<GeocodeResult[]>;
  /** Pasarela de cobro. Por defecto: `getGateway()`. */
  gateway?: () => PaymentGateway | null | Promise<PaymentGateway | null>;
  /** Topes de quien llama sobre lo cotizado, evaluados antes de guardar el borrador. */
  checkQuote?: (quote: { units: number; total: number }) => ActionError | null;
  /** Topes sobre el borrador que `confirmOrder` va a reclamar, evaluados antes del claim. */
  checkDraft?: (draft: OrderDraft) => ActionError | null | Promise<ActionError | null>;
}

/** Motivo estable de un rechazo, para que quien llama (el Worker) decida sin leer el texto. */
export type ActionErrorCode =
  | "closed"
  | "no_draft"
  | "expired"
  | "not_confirmed"
  | "claim_lost"
  | "address_not_found"
  | "out_of_zone"
  | "min_order"
  | "product_unavailable"
  | "promo_unavailable"
  | "total_changed"
  | "pickup_only"
  | "orders_disabled"
  | "payment_not_supported"
  | "limit_exceeded"
  | "forbidden"
  | "human_takeover"
  | "schedule_invalid"
  | "account_required"
  | "points_unavailable"
  | "relink_required"
  | "reward_invalid"
  | "unavailable";

export interface ActionError {
  error: string;
  code?: ActionErrorCode;
  /** Solo con `payment_not_supported`: los medios que sí se pueden usar ahora. */
  payment_methods?: CheckoutMethod[];
  /** Solo con `relink_required`: la cuenta vencida, para que quien llama la desvincule. */
  relink?: RelinkTarget;
}

export interface QuoteInput {
  /** `options`: sabores de la docena o bebidas de una promo; `qty` por unidad de la línea. */
  items: Array<{ product_id: string; qty: number; options?: Array<{ option_id: number; qty: number }> }>;
  /** Obligatoria en envío; en retiro se ignora. */
  address?: string;
  /** Por defecto envío. */
  fulfillment?: Fulfillment;
  /** Indicaciones del cliente (ya limpias, máx. 300): se guardan en el borrador y van a orders.notes. */
  notes?: string;
  /** Pedido programado: «YYYY-MM-DDTHH:mm» en hora de Argentina (o con zona). Ausente = lo antes posible. */
  scheduled_for?: string;
  /** Canje de puntos (id de `REWARDS`). Solo con cuenta y teléfono verificados; la identidad la deduce el servidor. */
  reward_id?: string;
  /** Nombre dicho por el cliente (ya limpio). Sin él, una recotización conserva el del borrador anterior. */
  customer_name?: string;
  /** El pedido lo armó el cliente en el sitio web: queda registrado en la bitácora del pedido. */
  site_order?: { number?: number };
}

export interface QuoteResult {
  /** `price` es el unitario con las opciones incluidas; `options` (por unidad) solo si la línea las lleva. */
  lines: Array<{ name: string; qty: number; price: number; options?: Array<{ name: string; qty: number }> }>;
  subtotal: number;
  delivery_fee: number;
  /** Canje aplicado: `discount` ya está restado de `total`. Ausente si no hay canje. */
  reward?: { id: string; name: string; discount: number; points_cost: number };
  /** Saldo a favor (pesos) que se descuenta de este pedido; 0 si no tiene. `total` ya lo trae restado. */
  credit_applied: number;
  /** Lo que paga el cliente: subtotal − canje + envío − saldo a favor. */
  total: number;
  zone: unknown;
  /** Modalidad cotizada: con `pickup` no hay dirección ni envío. */
  fulfillment?: Fulfillment;
  /** Hay zona de envío gratis y esta dirección paga recargo: el bot lo avisa en el resumen. */
  free_zone_available?: boolean;
  /** Vacío en retiro. */
  resolved_address: string;
  /** Indicaciones del cliente tal como quedaron en el borrador; el resumen las muestra. */
  notes?: string;
  /** Pedido programado: hora validada (ISO UTC) y cómo decírsela al cliente («mañana a las 13:00»). */
  scheduled_for?: string;
  scheduled_text?: string;
  /** Puntos que suma el cliente con este pedido: misma cuenta que al crearlo (`pointsForLines`). */
  points: number;
  /** Medios de pago que se pueden usar ahora; el Worker arma con esto la pregunta de la forma de pago. */
  payment_methods: CheckoutMethod[];
  note: string;
}

export interface ConfirmInput {
  payment_method: OrderPaymentMethod;
  notes?: string;
}

export type ConfirmResult =
  | ActionError
  | { ok: true; awaiting_payment: true; payment_url: string; total: number; note: string; scheduled_text?: string }
  | { ok: true; order_code: string; total: number; payment_method: OrderPaymentMethod; fulfillment: Fulfillment; scheduled_text?: string };

/** `paid`: el pedido cancelado tenía un pago online acreditado (Mercado Pago aprobado); efectivo o sin pago = false. */
export type CancelResult = ActionError | { ok: true; note?: string; paid?: boolean };

export type OrderStatusResult =
  | { found: false }
  | { found: true; awaiting_payment: true; total: number; payment_url: string | null; expires_at: string }
  | {
      found: true;
      order_code: string;
      status: string;
      items: string | null;
      total: number;
      courier: string | null;
      /** Solo en retiro: el bot no habla de repartidor ni de «en camino». */
      fulfillment?: Fulfillment;
      /** El repartidor ya retiró el pedido (picked_up_at): distingue «listo» de «ya salió» en «En Camino». */
      picked_up: boolean;
      minutes_since_order: number;
    };

export type CustomerResult =
  | { known: false; name: string | null }
  | { known: true; name: string | null; saved_address: string | null; recent_orders: unknown[] };

/** Pone la altura primero («1234, Av. Corrientes, CABA»), como la devuelve Nominatim y exige `chooseGeocodeMatch`. */
function numberFirst(address: string): string {
  const [head = "", ...rest] = address.split(",");
  const m = head.trim().match(/^(.*?)\s+(\d{1,5})$/);
  return m ? [m[2], m[1], ...rest.map((r) => r.trim())].join(", ") : address;
}

/** En el demo no hay internet: se busca entre las direcciones de ejemplo. */
function demoGeocode(query: string): GeocodeResult[] {
  const words = query.toLowerCase().split(/[\s,]+/).filter((w) => w.length >= 4);
  return SAMPLE_ADDRESSES.filter((a) => {
    const haystack = `${a.label} ${a.address}`.toLowerCase();
    return haystack.includes(query.toLowerCase()) || words.some((w) => haystack.includes(w));
  }).map((a) => ({ label: numberFirst(a.address), lat: a.lat, lng: a.lng }));
}

const clock = (deps: OrderActionDeps): Date => (deps.now ?? (() => new Date()))();
const actorOf = (deps: OrderActionDeps): string => deps.actor ?? "agente";

export const isActionError = (value: unknown): value is ActionError =>
  typeof value === "object" && value !== null && typeof (value as { error?: unknown }).error === "string";

const FAILURE_CODES: readonly ActionErrorCode[] = ["closed", "out_of_zone", "min_order", "product_unavailable", "promo_unavailable", "total_changed", "pickup_only", "reward_invalid"];
/** Pasa el `code` de una falla de negocio solo si es uno de los conocidos. `points_insufficient` (el débito de puntos perdió la carrera) también es un canje inválido. */
function failure(out: { message: string; code?: string }): ActionError {
  const code = FAILURE_CODES.find((c) => c === (out.code === "points_insufficient" ? "reward_invalid" : out.code));
  return code ? { error: out.message, code } : { error: out.message };
}

/** El servidor, no el modelo, decide si se pueden tomar pedidos: cerrado o en pausa = no. */
export async function closedReason(db: Db, now: Date = new Date(), scheduled = false): Promise<string | null> {
  const settings = await loadAgentSettings(db);
  if (settings.paused) return "El local pausó los pedidos por ahora.";
  // Un pedido programado se toma con el local cerrado: el horario se valida contra la hora pedida (`validateSchedule`).
  if (scheduled) return null;
  if (!isOpenNow(settings.hours.open, settings.hours.close, now, undefined, settings.hours.days)) {
    const today = isOpenDayToday(settings.hours.days, now) ? "" : " Hoy no abrimos.";
    return `El local está cerrado.${today} Abre ${describeScheduleInline(settings.hours)}.`;
  }
  return null;
}

/**
 * Relee la conversación de la base. Si no se puede leer (error o sin fila) devuelve un error:
 * nunca cae al valor que se tenía en memoria, que puede estar viejo (borrador ya reclamado).
 */
export async function reloadConversation(deps: OrderActionDeps): Promise<Conversation | ActionError> {
  const id = deps.conversationId ?? deps.conversation?.id;
  if (!id) return { error: "Falta la conversación." };
  const { data, error } = await deps.db.from("wa_conversations").select("*").eq("id", id).maybeSingle();
  if (error || !data) return { error: "No pude leer la conversación. Probá de nuevo en un momento." };
  return data;
}

async function latestOrder(deps: OrderActionDeps, clientId: string | null) {
  if (!clientId) return null;
  const { data } = await deps.db
    .from("orders")
    .select("id, status, items_desc, total, courier_name, fulfillment, created_at, picked_up_at")
    .eq("client_id", clientId)
    .order("created_at", { ascending: false })
    .limit(1);
  return data?.[0] ?? null;
}

export async function customerInfo(deps: OrderActionDeps): Promise<CustomerResult | ActionError> {
  const { db } = deps;
  const conversation = await reloadConversation(deps);
  if (isActionError(conversation)) return conversation;
  if (!conversation.client_id) return { known: false, name: conversation.contact_name };
  const [{ data: client }, { data: orders }] = await Promise.all([
    db.from("clients").select("name, address").eq("id", conversation.client_id).maybeSingle(),
    db
      .from("orders")
      .select("items_desc, total, status, created_at")
      .eq("client_id", conversation.client_id)
      .order("created_at", { ascending: false })
      .limit(HISTORY_ORDERS),
  ]);
  return { known: true, name: client?.name ?? conversation.contact_name, saved_address: client?.address ?? null, recent_orders: orders ?? [] };
}

/** Cotiza y guarda el borrador en la conversación. */
export async function quoteOrder(deps: OrderActionDeps, input: QuoteInput): Promise<QuoteResult | ActionError> {
  const { db } = deps;
  // Pedido programado: se valida la hora (anticipación, máximo y horario de atención) y el local puede estar cerrado ahora.
  let schedule: { scheduledFor: string; text: string } | null = null;
  if (input.scheduled_for) {
    const settings = await loadAgentSettings(db);
    const checked = validateSchedule(input.scheduled_for, clock(deps), settings.hours, settings.schedule);
    if (!checked.ok) return { error: checked.message, code: "schedule_invalid" };
    schedule = checked;
  }
  const closed = await closedReason(db, clock(deps), schedule !== null);
  if (closed) return { error: closed, code: "closed" };
  const conversation = await reloadConversation(deps);
  if (isActionError(conversation)) return conversation;
  const pickup = input.fulfillment === "pickup";
  let place: GeocodeResult | null = null;
  let deliveryAddress = "";
  if (!pickup) {
    if (!input.address?.trim()) return { error: "Falta la dirección de entrega." };
    const { zones, quoteOptions: { local } } = await loadDeliverySettings(db);
    // El geocoder no entiende "piso 3 dto B": se busca solo calle y altura, y el piso/depto se guarda aparte.
    const { street, extra } = splitAddressExtra(input.address);
    const found = deps.geocode
      ? await deps.geocode(street, local).catch(() => [])
      : isDemoMode()
        ? demoGeocode(street)
        : await geocodeAddress(street, local).catch(() => []);
    // Mismas reglas que el portal: cerca del local, inequívoco y con la altura pedida. Un punto dudoso
    // cobraría una zona y un envío equivocados, así que ante la duda se pide una dirección más precisa.
    place = chooseGeocodeMatch(street, found, local, deliveryReachKm(zones));
    if (!place) return { error: "No encontré esa dirección 😕 ¿Me pasás calle, altura y barrio?", code: "address_not_found" };
    // La dirección del pedido lleva el piso/depto para el repartidor.
    deliveryAddress = (extra ? `${place.label} — ${extra}` : place.label).slice(0, 200);
  }

  const items = input.items.map((i) => ({ productId: i.product_id, qty: i.qty, ...(i.options?.length ? { options: i.options } : {}) }));
  const priced = await priceOrder(db, items, place ? { address: place.label, lat: place.lat, lng: place.lng } : null, {
    at: schedule ? new Date(schedule.scheduledFor) : clock(deps),
    channel: "bot",
  });
  if (!priced.ok) return failure(priced);

  const { lines, subtotal, fee, minOrder, zone, freeZoneAvailable } = priced.value;
  // Topes de quien llama: se evalúan ANTES de guardar, así un borrador fuera de tope nunca existe.
  const rejected = deps.checkQuote?.({ units: lines.reduce((sum, l) => sum + l.units, 0), total: subtotal + fee });
  if (rejected) return rejected;
  let applied: AppliedReward | null = null;
  if (input.reward_id) {
    const access = await pointsAccess(db, conversation, { now: () => clock(deps) });
    if (!access.ok) return { error: access.error, code: access.code, ...("relink" in access ? { relink: access.relink } : {}) };
    const resolved = await resolveReward(db, access.clientId, input.reward_id, priced.value, { detailed: true });
    if (!resolved.ok) return failure(resolved);
    applied = resolved.value;
  }
  const discount = applied?.discount ?? 0;
  const customerName = cleanOrderName(input.customer_name) ?? parseDraft(conversation.state)?.customerName;
  // El saldo a favor (menos lo reservado en pagos pendientes) paga parte del pedido, envío incluido, después del canje.
  const creditApplied = conversation.client_id ? Math.min(await availableCredit(db, conversation.client_id), subtotal - discount + fee) : 0;
  const draft: OrderDraft = {
    items: lines.map((l) => ({
      productId: l.productId,
      qty: l.qty,
      ...(l.options?.length ? { options: l.options.map((o) => ({ option_id: o.option_id, qty: o.qty })) } : {}),
    })),
    ...(place ? { address: deliveryAddress, lat: place.lat, lng: place.lng } : { fulfillment: "pickup" as const }),
    fee,
    subtotal,
    minOrder,
    ...(applied ? { rewardId: applied.reward.id, rewardDiscount: discount } : {}),
    ...(creditApplied > 0 ? { creditApplied } : {}),
    ...(input.notes ? { notes: input.notes.slice(0, 300) } : {}),
    ...(customerName ? { customerName } : {}),
    ...(input.site_order ? { origin: `Pedido del sitio${input.site_order.number ? ` #${input.site_order.number}` : ""}` } : {}),
    ...(schedule ? { scheduledFor: schedule.scheduledFor } : {}),
    quotedByMessageId: deps.messageId,
    quotedAt: clock(deps).toISOString(),
  };
  // Si el borrador no quedó guardado, no se ofrece la cotización: confirmar después daría "sin cotización".
  const saved = await updateConversationState(db, conversation.id, (state) => withDraft(state, draft)).catch(() => false);
  if (!saved) return { error: "No pude guardar la cotización. Probá de nuevo.", code: "unavailable" };

  return {
    lines: lines.map((l) => ({
      name: l.name,
      qty: l.qty,
      price: l.price,
      ...(l.options?.length ? { options: l.options.map((o) => ({ name: o.name, qty: o.qty })) } : {}),
    })),
    subtotal,
    delivery_fee: fee,
    ...(applied ? { reward: { id: applied.reward.id, name: applied.reward.nombre, discount, points_cost: applied.reward.puntosRequeridos } } : {}),
    credit_applied: creditApplied,
    total: subtotal - discount + fee - creditApplied,
    zone,
    ...(pickup ? { fulfillment: "pickup" as const } : {}),
    ...(freeZoneAvailable && fee > 0 ? { free_zone_available: true } : {}),
    resolved_address: place?.label ?? "",
    ...(draft.notes ? { notes: draft.notes } : {}),
    ...(schedule ? { scheduled_for: schedule.scheduledFor, scheduled_text: schedule.text } : {}),
    points: pointsForLines(lines),
    payment_methods: await loadAvailableMethods(db, deps.gateway ?? getGateway),
    note: "Mostrale el resumen y preguntale si confirma. No crees el pedido hasta su respuesta.",
  };
}

/**
 * Rechaza un medio apagado (o «Tarjeta») antes de reclamar el borrador, así queda para reintentar con otro.
 * Con el saldo a favor cubriendo todo el pedido no se cobra nada y el Worker manda «Efectivo» sin que el cliente lo
 * elija: se acepta mientras quede algún medio habilitado.
 */
async function paymentMethodError(deps: OrderActionDeps, draft: OrderDraft, method: OrderPaymentMethod): Promise<ActionError | null> {
  const available = await loadAvailableMethods(deps.db, deps.gateway ?? getGateway);
  const covered = draftTotal(draft) <= 0;
  const message = covered && available.length > 0 ? null : methodRejection(method, available);
  return message ? { error: message, code: "payment_not_supported", payment_methods: available } : null;
}

export async function confirmOrder(deps: OrderActionDeps, input: ConfirmInput): Promise<ConfirmResult> {
  const { db } = deps;
  const conversation = await reloadConversation(deps);
  if (isActionError(conversation)) return conversation;
  const draftState = parseDraft(conversation.state);
  const closed = await closedReason(db, clock(deps), Boolean(draftState?.scheduledFor));
  if (closed) return { error: closed, code: "closed" };
  const check = mayConfirm(draftState, deps.messageId, clock(deps));
  if (!check.ok) return { error: check.reason, code: check.code };
  // Antes del horario: si el medio no está disponible, el rechazo tiene que ser ese y no uno que sugiera otro medio.
  const methodError = await paymentMethodError(deps, check.draft, input.payment_method);
  if (methodError) return methodError;
  // El canje se valida otra vez con la identidad de ahora (la vinculación pudo deshacerse desde la cotización); el borrador queda para reintentar.
  if (check.draft.rewardId) {
    const access = await pointsAccess(db, conversation, { now: () => clock(deps) });
    if (!access.ok) return { error: access.error, code: access.code, ...("relink" in access ? { relink: access.relink } : {}) };
  }
  // El reloj siguió corriendo desde la cotización: la hora programada tiene que seguir siendo válida.
  if (check.draft.scheduledFor) {
    const settings = await loadAgentSettings(db);
    const again = validateSchedule(check.draft.scheduledFor, clock(deps), settings.hours, settings.schedule);
    if (!again.ok) return { error: again.message, code: "schedule_invalid" };
    // El link de Mercado Pago dura 30 min: la hora tiene que seguir siendo válida (anticipación mínima) después de que venza.
    const needed = mercadoPagoLeadMin(settings.schedule);
    if (input.payment_method === "Mercado Pago" && Date.parse(check.draft.scheduledFor) - clock(deps).getTime() < needed * 60_000) {
      return { error: `Para pagar con Mercado Pago un pedido programado necesitamos al menos ${needed} minutos de anticipación. Elegí otra hora u otra forma de pago.`, code: "schedule_invalid" };
    }
  }
  // Sobre el borrador que se va a reclamar (recién releído), no sobre uno leído antes.
  const rejected = await deps.checkDraft?.(check.draft);
  if (rejected) return rejected;

  const { draft } = check;

  // Se reclama el borrador ANTES de crear el pedido: si dos "sí" llegan a la vez, solo uno
  // logra el update (el otro ve otro `updated_at`) y el segundo no crea un pedido duplicado.
  const { data: claimed } = await db
    .from("wa_conversations")
    .update({ state: withDraft(conversation.state, null) as Json })
    .eq("id", conversation.id)
    .eq("updated_at", conversation.updated_at)
    .select("id")
    .maybeSingle();
  if (!claimed) return { error: "Ya se está procesando tu confirmación. Esperá un momento.", code: "claim_lost" };

  // Condicionado por updated_at y mergeado sobre el estado actual: no pisa marcas de idempotencia ajenas.
  const restoreDraft = async () => {
    const restored = await updateConversationState(db, conversation.id, (state) => withDraft(state, draft)).catch(() => false);
    if (!restored) console.error("[order-actions] no se pudo restaurar el borrador", conversation.id);
  };

  // Pasado el claim, cualquier excepción devuelve el borrador: si no, el cliente pierde la cotización.
  try {
    const result = await createFromDraft(deps, conversation, draft, input);
    // Un canje rechazado no se reintenta con el mismo borrador: el cliente vio un total con el descuento y sin canje sería otro.
    if ("error" in result && result.code !== "reward_invalid") await restoreDraft();
    return result;
  } catch (error: unknown) {
    console.error("[order-actions] confirmOrder falló después del claim", error);
    await restoreDraft();
    return { error: "No pude crear el pedido. Probá de nuevo en un momento." };
  }
}

async function createFromDraft(
  deps: OrderActionDeps,
  conversation: Conversation,
  draft: OrderDraft,
  input: ConfirmInput,
): Promise<ConfirmResult> {
  const { db } = deps;
  const scheduledText = draft.scheduledFor ? describeScheduled(draft.scheduledFor, clock(deps)) : undefined;
  const scheduled = scheduledText ? { scheduled_text: scheduledText } : {};
  const order = {
    clientId: await ensureClientForConversation(db, conversation, draft.customerName),
    items: draft.items,
    fulfillment: draft.fulfillment ?? ("delivery" as const),
    address: draft.address !== undefined && draft.lat !== undefined && draft.lng !== undefined ? { address: draft.address, lat: draft.lat, lng: draft.lng } : null,
    paymentMethod: input.payment_method,
    notes: input.notes || draft.notes,
    channel: "whatsapp" as const,
    ...(draft.origin ? { origin: draft.origin } : {}),
    ...(draft.scheduledFor ? { scheduledFor: draft.scheduledFor } : {}),
    actor: actorOf(deps),
    // Lo que el cliente aceptó: con el canje y el saldo a favor ya descontados. Si cambiaron, el total no coincide y se recotiza.
    expectedTotal: draftTotal(draft),
    ...(draft.rewardId ? { rewardId: draft.rewardId, rewardDetail: true } : {}),
  };

  // Mercado Pago: no se crea el pedido, se abre el pago y se le pasa el link al cliente.
  if (input.payment_method === "Mercado Pago") {
    const gateway = await (deps.gateway ?? getGateway)();
    const started = gateway
      ? await startOnlinePayment(db, gateway, order)
      : ({ ok: false, message: "El pago con Mercado Pago todavía no está habilitado." } as const);
    if (!started.ok) return failure(started);
    // El saldo a favor cubrió todo: no hay link de pago, el pedido ya está creado.
    if (started.value.order) {
      return { ok: true, order_code: `#${started.value.order.id.slice(0, 8).toUpperCase()}`, total: 0, payment_method: input.payment_method, fulfillment: order.fulfillment, ...scheduled };
    }
    return {
      ok: true,
      awaiting_payment: true,
      payment_url: started.value.url,
      total: started.value.total,
      ...scheduled,
      note: "Mandale el link de pago al cliente. El pedido se confirma y pasa a la cocina cuando se acredite el pago; el link vence en 30 minutos.",
    };
  }

  const created = await createDeliveryOrder(db, order);
  // No se creó: el borrador vuelve (lo hace quien llama) para poder reintentar o recotizar.
  if (!created.ok) return failure(created);

  return {
    ok: true,
    order_code: `#${created.value.id.slice(0, 8).toUpperCase()}`,
    total: Number(created.value.total),
    payment_method: input.payment_method,
    fulfillment: order.fulfillment,
    ...scheduled,
  };
}

export async function orderStatus(deps: OrderActionDeps): Promise<OrderStatusResult | ActionError> {
  const { db } = deps;
  const conversation = await reloadConversation(deps);
  if (isActionError(conversation)) return conversation;
  const clientId = conversation.client_id;
  const pending = clientId ? await latestPendingIntent(db, clientId, clock(deps)) : null;
  if (pending) {
    return { found: true, awaiting_payment: true, total: Number(pending.total), payment_url: pending.checkout_url, expires_at: pending.expires_at };
  }
  const order = await latestOrder(deps, clientId);
  if (!order) return { found: false };
  return {
    found: true,
    order_code: `#${order.id.slice(0, 8).toUpperCase()}`,
    status: order.status,
    items: order.items_desc,
    total: Number(order.total),
    courier: order.courier_name,
    ...(order.fulfillment === "pickup" ? { fulfillment: "pickup" as const } : {}),
    picked_up: Boolean(order.picked_up_at),
    minutes_since_order: minutesSince(order.created_at, clock(deps).getTime()),
  };
}

async function hasApprovedPayment(db: OrderActionDeps["db"], orderId: string): Promise<boolean> {
  const { data } = await db.from("payment_intents").select("id").eq("order_id", orderId).eq("status", "approved").limit(1);
  return (data?.length ?? 0) > 0;
}

export async function cancelOrder(deps: OrderActionDeps): Promise<CancelResult> {
  const { db } = deps;
  const conversation = await reloadConversation(deps);
  if (isActionError(conversation)) return conversation;
  const pending = conversation.client_id ? await latestPendingIntent(db, conversation.client_id, clock(deps)) : null;
  if (pending && conversation.client_id) {
    return (await cancelPendingIntent(db, pending.id, conversation.client_id))
      ? { ok: true, note: "Se canceló el pago pendiente. No se cobró nada." }
      : { error: "Ese pago ya no se puede cancelar." };
  }
  const order = await latestOrder(deps, conversation.client_id);
  if (!order || !conversation.client_id) return { error: "No encontré un pedido para cancelar." };

  // Se mira ANTES de cancelar: al reembolsar, el pago pasa de "approved" a "refunded".
  const paid = await hasApprovedPayment(db, order.id);
  const result = await cancelOrderForClient(db, order.id, conversation.client_id, actorOf(deps));
  return result.ok ? { ok: true, paid } : { error: result.message };
}
