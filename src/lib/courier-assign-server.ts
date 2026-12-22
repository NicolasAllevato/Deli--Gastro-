import type { createAdminClient } from "@/utils/db/admin";
import { shiftDay } from "@/lib/courier-shift-day";
import {
  COURIER_ASSIGN_MODE_KEY,
  buildCandidates,
  courierMaySelfAssign,
  parseAssignMode,
  pickCourier,
  type CourierAssignMode,
  needsAutoAssign,
  type AssignableOrder,
  type CourierRef,
  type OrderCourierFields,
} from "@/lib/courier-assign";
import { isCourierApproved, resolveApprovedCourierByName } from "@/lib/courier-shifts";
import { courierToVerify } from "@/lib/courier-gate";
import type { UserRole } from "@/lib/auth/roles";

type Db = ReturnType<typeof createAdminClient>;

/** Modo guardado en `global_config`; si falta o no se puede leer, "libre" (el comportamiento de siempre). */
export async function getAssignMode(db: Db): Promise<CourierAssignMode> {
  const { data, error } = await db.from("global_config").select("value").eq("key", COURIER_ASSIGN_MODE_KEY).maybeSingle();
  if (error) {
    console.error("[courier-assign] leyendo el modo", error.message);
    return parseAssignMode(null);
  }
  return parseAssignMode(data?.value);
}

/**
 * Si el repartidor puede ver y tomar pedidos sin asignar: modo libre y habilitado hoy. Si la habilitación
 * no se puede leer, falla cerrado (solo ve lo suyo).
 */
export async function courierCanWorkPool(db: Db, mode: CourierAssignMode, userId: string): Promise<boolean> {
  if (!courierMaySelfAssign(mode)) return false;
  try {
    return await isCourierApproved(db, userId);
  } catch (error: unknown) {
    console.error("[courier-assign] leyendo la habilitación", error instanceof Error ? error.message : "error");
    return false;
  }
}

/** Repartidor habilitado hoy con menos pedidos en curso (empate: el que hace más que no recibe uno). */
export async function autoPickCourier(db: Db, now = new Date()): Promise<CourierRef | null> {
  const { data: shifts, error } = await db
    .from("courier_shifts")
    .select("user_id, courier_name")
    .eq("shift_day", shiftDay(now))
    .eq("status", "approved");
  if (error) throw new Error(error.message);
  const approved = (shifts ?? []).map((s) => ({ userId: s.user_id, name: s.courier_name }));
  if (approved.length === 0) return null;
  const ids = approved.map((c) => c.userId);
  const names = [...new Set(approved.map((c) => c.name))];

  const [{ data: active, error: activeError }, { data: events, error: eventsError }] = await Promise.all([
    db.from("orders").select("courier_user_id").in("status", ["En Preparación", "En Camino"]).in("courier_user_id", ids),
    db.from("order_events").select("detail, created_at").eq("event", "assigned").in("detail", names).order("created_at", { ascending: false }).limit(500),
  ]);
  if (activeError) throw new Error(activeError.message);
  if (eventsError) throw new Error(eventsError.message);

  // El detalle del evento guarda el nombre (bitácora): solo desempata, no autoriza nada.
  const lastAssigned = new Map<string, string>();
  for (const e of events ?? []) {
    if (e.detail && !lastAssigned.has(e.detail)) lastAssigned.set(e.detail, e.created_at);
  }
  return pickCourier(buildCandidates(approved, (active ?? []).map((o) => o.courier_user_id), lastAssigned));
}

/**
 * Modo automático: repartidor que le toca a un delivery que sale sin uno. Vacío si el modo no es automático, si el pedido no lo
 * necesita o si no hay habilitados. Un fallo se registra y deja el pedido sin asignar (el cambio de estado sigue).
 */
export async function autoAssignFields(db: Db, order: AssignableOrder): Promise<{ courier_name?: string; courier_user_id?: string }> {
  try {
    if (!needsAutoAssign(await getAssignMode(db), order)) return {};
    const picked = await autoPickCourier(db);
    return picked ? { courier_name: picked.name, courier_user_id: picked.userId } : {};
  } catch (error: unknown) {
    console.error("[orders] asignación automática", error);
    return {};
  }
}

export interface CourierChangeInput {
  role: UserRole;
  /** Quien hace la llamada: para el repartidor es el que queda asignado al tomar un pedido. */
  self: CourierRef;
  /** `courier_name` del cuerpo: `undefined` no lo toca, `null` desasigna. */
  requested: string | null | undefined;
  current: OrderCourierFields;
}

export type CourierChange =
  | { ok: true; fields: { courier_name?: string | null; courier_user_id?: string | null } }
  | { ok: false; status: number; error: string };

/**
 * Qué escribir en `courier_name` y `courier_user_id` (siempre juntos) y si la habilitación del día lo permite.
 * Repartidor: se asigna a sí mismo, con habilitación (403). Admin: el nombre pedido se resuelve a un habilitado hoy;
 * si no hay ninguno, o hay dos con el mismo nombre, 409.
 */
export async function resolveCourierChange(db: Db, input: CourierChangeInput): Promise<CourierChange> {
  const none: CourierChange = { ok: true, fields: {} };
  if (input.requested === undefined && input.role !== "repartidor") return none;
  if (input.requested === null) return { ok: true, fields: { courier_name: null, courier_user_id: null } };

  const target = courierToVerify({ role: input.role, ownUserId: input.self.userId, requested: input.requested, current: input.current });

  if (input.role === "repartidor") {
    if (target !== null && !(await isCourierApproved(db, input.self.userId))) {
      return { ok: false, status: 403, error: "El local todavía no te habilitó hoy." };
    }
    return typeof input.requested === "string" ? { ok: true, fields: { courier_name: input.self.name, courier_user_id: input.self.userId } } : none;
  }

  if (target !== null && "name" in target) {
    const resolved = await resolveApprovedCourierByName(db, target.name);
    if (!resolved.ok) {
      const error =
        resolved.reason === "ambiguous"
          ? `Hay más de un repartidor habilitado hoy llamado ${target.name}. Pedile a uno que cambie el nombre para poder asignarlo.`
          : `${target.name} no está habilitado hoy.`;
      return { ok: false, status: 409, error };
    }
    return { ok: true, fields: { courier_name: resolved.courier.name, courier_user_id: resolved.courier.userId } };
  }
  // Mismo nombre ya asignado a un repartidor con usuario: se reenvían los dos campos sin exigir habilitación.
  if (typeof input.requested === "string" && input.current.courier_user_id !== null) {
    return { ok: true, fields: { courier_name: input.requested, courier_user_id: input.current.courier_user_id } };
  }
  return none;
}
