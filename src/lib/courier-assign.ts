/**
 * Modo de asignación de repartidores (`global_config.courier_assign_mode`). Sin imports: lo usan la app y
 * el Worker de Fudo, así los dos leen y deciden igual.
 * - libre (por defecto): el repartidor habilitado toma pedidos sin asignar; el admin también asigna.
 * - manual: solo el admin asigna; el repartidor no puede autoasignarse.
 * - automatico: al salir un delivery se asigna al habilitado con menos pedidos en curso.
 */

export const COURIER_ASSIGN_MODE_KEY = "courier_assign_mode";
export const COURIER_ASSIGN_MODES = ["libre", "manual", "automatico"] as const;
export type CourierAssignMode = (typeof COURIER_ASSIGN_MODES)[number];
export const DEFAULT_ASSIGN_MODE: CourierAssignMode = "libre";

/** Valor guardado → modo. Cualquier cosa desconocida o ausente cae en "libre". */
export function parseAssignMode(raw: unknown): CourierAssignMode {
  return (COURIER_ASSIGN_MODES as readonly unknown[]).includes(raw) ? (raw as CourierAssignMode) : DEFAULT_ASSIGN_MODE;
}

/** Solo en modo libre el repartidor puede tomar un pedido sin asignar. */
export function courierMaySelfAssign(mode: CourierAssignMode): boolean {
  return mode === "libre";
}

/** Repartidor identificado por su usuario: el nombre solo se muestra, nunca autoriza. */
export interface CourierRef {
  userId: string;
  name: string;
}

export interface OrderCourierFields {
  courier_user_id: string | null;
  courier_name: string | null;
}

/**
 * De quién es un pedido para un usuario: suyo, libre (sin id ni nombre), de otro repartidor, o huérfano
 * (con nombre pero sin id: el repartidor se borró; solo el admin lo reasigna).
 */
export type CourierOwnership = "mine" | "free" | "other" | "orphan";

export function courierOwnership(order: OrderCourierFields, userId: string): CourierOwnership {
  if (order.courier_user_id !== null) return order.courier_user_id === userId ? "mine" : "other";
  return order.courier_name === null ? "free" : "orphan";
}

/**
 * Compuerta del PATCH del repartidor: si puede tocar el pedido según el modo. Lo suyo siempre;
 * lo demás solo en modo libre. Si es `false`, la API responde 403.
 */
export function courierMayActOn(mode: CourierAssignMode, order: OrderCourierFields, userId: string): boolean {
  return courierOwnership(order, userId) === "mine" || courierMaySelfAssign(mode);
}

/**
 * Pedidos que ve un repartidor: los suyos siempre; los sin asignar y los de otros solo si puede
 * trabajar el pozo (modo libre y habilitado hoy).
 */
export function ordersVisibleToCourier<T extends OrderCourierFields>(
  orders: readonly T[],
  userId: string,
  canSeePool: boolean,
): T[] {
  return canSeePool ? [...orders] : orders.filter((o) => o.courier_user_id === userId);
}

export interface CourierCandidate extends CourierRef {
  /** Pedidos en curso (asignados y sin entregar). */
  active: number;
  /** Última vez que recibió un pedido (ISO), o null si nunca. */
  lastAssignedAt: string | null;
}

/**
 * Repartidor que recibe el próximo delivery: el de menos pedidos en curso; empate, el que hace más tiempo
 * que no recibe uno (nunca = el primero); último desempate por nombre y id, para ser determinista.
 */
export function pickCourier(candidates: readonly CourierCandidate[]): CourierRef | null {
  const sorted = [...candidates].sort(
    (a, b) =>
      a.active - b.active ||
      (a.lastAssignedAt ?? "").localeCompare(b.lastAssignedAt ?? "") ||
      a.name.localeCompare(b.name) ||
      a.userId.localeCompare(b.userId),
  );
  const first = sorted[0];
  return first ? { userId: first.userId, name: first.name } : null;
}

export interface AssignableOrder {
  courier_user_id: string | null;
  courier_name: string | null;
  channel: string | null | undefined;
  fudo_sale_type?: string | null;
  delivery_address?: string | null;
  fulfillment?: string | null;
}

/** Si un pedido es un delivery (no take away): Fudo lo dice el tipo de venta; web/WhatsApp, la dirección. */
export function isDeliveryOrder(order: AssignableOrder): boolean {
  // Retiro en el local: nunca lleva repartidor.
  if (order.fulfillment === "pickup") return false;
  if (order.channel === "fudo") return order.fudo_sale_type === "DELIVERY";
  return Boolean(order.delivery_address?.trim());
}

/** Si el modo automático debe asignarle repartidor: delivery libre (nunca pisa uno asignado ni uno huérfano). */
export function needsAutoAssign(mode: CourierAssignMode, order: AssignableOrder): boolean {
  return mode === "automatico" && order.courier_user_id === null && order.courier_name === null && isDeliveryOrder(order);
}

/** Arma los candidatos a partir de los habilitados, los pedidos en curso (por id de repartidor) y las últimas asignaciones (por nombre: es bitácora). */
export function buildCandidates(
  approved: readonly CourierRef[],
  activeCourierUserIds: readonly (string | null)[],
  lastAssigned: ReadonlyMap<string, string>,
): CourierCandidate[] {
  const byId = new Map(approved.map((c) => [c.userId, c]));
  return [...byId.values()].map((c) => ({
    userId: c.userId,
    name: c.name,
    active: activeCourierUserIds.filter((id) => id === c.userId).length,
    lastAssignedAt: lastAssigned.get(c.name) ?? null,
  }));
}

/**
 * Selector con estado para asignar varios pedidos en una misma corrida: cada asignación suma carga y
 * actualiza la última hora, así no van todos al mismo repartidor.
 */
export function courierPicker(candidates: readonly CourierCandidate[], now: string): () => CourierRef | null {
  const pool = candidates.map((c) => ({ ...c }));
  return () => {
    const picked = pickCourier(pool);
    if (picked === null) return null;
    const index = pool.findIndex((c) => c.userId === picked.userId);
    pool[index] = { ...pool[index], active: pool[index].active + 1, lastAssignedAt: now };
    return picked;
  };
}
