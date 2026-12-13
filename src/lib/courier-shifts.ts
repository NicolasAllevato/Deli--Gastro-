import type { createAdminClient } from "@/utils/db/admin";
import { isDemoMode } from "@/lib/demo/mode";
import { shiftDay, type ShiftStatus } from "@/lib/courier-shift-day";
import type { CourierRef } from "@/lib/courier-assign";
import { DEMO_ACCOUNTS } from "@/lib/demo/users";

type Db = ReturnType<typeof createAdminClient>;

/** Habilitación diaria de repartidores. En modo demo todos quedan habilitados. */

export interface CourierShift {
  id: string;
  userId: string;
  courierName: string;
  day: string;
  status: ShiftStatus;
  requestedAt: string;
  decidedAt: string | null;
}

interface ShiftRow {
  id: string;
  user_id: string;
  courier_name: string;
  shift_day: string;
  status: string;
  requested_at: string;
  decided_at: string | null;
}

const COLUMNS = "id, user_id, courier_name, shift_day, status, requested_at, decided_at";

function toShift(row: ShiftRow): CourierShift {
  return {
    id: row.id,
    userId: row.user_id,
    courierName: row.courier_name,
    day: row.shift_day,
    status: row.status as ShiftStatus,
    requestedAt: row.requested_at,
    decidedAt: row.decided_at,
  };
}

/**
 * Pide la habilitación del día al abrir la sesión. Si ya existe (aceptada, pendiente o rechazada), la deja
 * como está: el repartidor no puede volver a pedirla después de un rechazo recargando la página.
 */
export async function requestShift(db: Db, userId: string, courierName: string, now = new Date()): Promise<ShiftStatus> {
  if (isDemoMode()) return "approved";
  const day = shiftDay(now);
  const { error } = await db
    .from("courier_shifts")
    .upsert({ user_id: userId, courier_name: courierName, shift_day: day }, { onConflict: "user_id,shift_day", ignoreDuplicates: true });
  if (error) throw new Error(error.message);
  const { data, error: readError } = await db
    .from("courier_shifts")
    .select("*")
    .eq("user_id", userId)
    .eq("shift_day", day)
    .maybeSingle();
  if (readError) throw new Error(readError.message);
  return (data?.status as ShiftStatus | undefined) ?? "pending";
}

/** Solicitudes y habilitaciones del día de trabajo actual, las pendientes primero. */
export async function listShifts(db: Db, now = new Date()): Promise<CourierShift[]> {
  if (isDemoMode()) return [];
  const { data, error } = await db
    .from("courier_shifts")
    .select(COLUMNS)
    .eq("shift_day", shiftDay(now))
    .order("requested_at", { ascending: true });
  if (error) throw new Error(error.message);
  const order: Record<ShiftStatus, number> = { pending: 0, approved: 1, rejected: 2 };
  return (data as ShiftRow[]).map(toShift).sort((a, b) => order[a.status] - order[b.status]);
}

/** Repartidores habilitados hoy (id y nombre). `null` en modo demo: ahí no se filtra. */
export async function approvedCouriers(db: Db, now = new Date()): Promise<CourierRef[] | null> {
  if (isDemoMode()) return null;
  const { data, error } = await db
    .from("courier_shifts")
    .select("user_id, courier_name")
    .eq("shift_day", shiftDay(now))
    .eq("status", "approved");
  if (error) throw new Error(error.message);
  const byId = new Map<string, CourierRef>();
  for (const r of data ?? []) byId.set(r.user_id, { userId: r.user_id, name: r.courier_name });
  return [...byId.values()];
}

/** Nombres de los repartidores habilitados hoy (sin repetir). `null` en modo demo. */
export async function approvedCourierNames(db: Db, now = new Date()): Promise<string[] | null> {
  const couriers = await approvedCouriers(db, now);
  return couriers === null ? null : [...new Set(couriers.map((c) => c.name))];
}

/** Si un repartidor puede tomar o recibir pedidos hoy. */
export async function isCourierApproved(db: Db, userId: string, now = new Date()): Promise<boolean> {
  const couriers = await approvedCouriers(db, now);
  return couriers === null || couriers.some((c) => c.userId === userId);
}

export type CourierByName = { ok: true; courier: CourierRef } | { ok: false; reason: "not_approved" | "ambiguous" };

/**
 * Resuelve el nombre que pide el admin a un usuario entre los habilitados hoy. En demo se busca en las
 * cuentas demo (no hay turnos). Dos habilitados distintos con el mismo nombre no se adivinan: `ambiguous`.
 */
export async function resolveApprovedCourierByName(db: Db, name: string, now = new Date()): Promise<CourierByName> {
  const approved = await approvedCouriers(db, now);
  const pool: CourierRef[] =
    approved ?? DEMO_ACCOUNTS.filter((a) => a.role === "repartidor").map((a) => ({ userId: a.id, name: a.name }));
  const matches = pool.filter((c) => c.name === name);
  if (matches.length === 0) return { ok: false, reason: "not_approved" };
  if (matches.length > 1) return { ok: false, reason: "ambiguous" };
  return { ok: true, courier: matches[0] };
}

/** Acepta o rechaza una solicitud del día actual. También sirve para deshabilitar a alguien ya aceptado. */
export async function decideShift(
  db: Db,
  id: string,
  status: Exclude<ShiftStatus, "pending">,
  now = new Date(),
): Promise<CourierShift | null> {
  const { data, error } = await db
    .from("courier_shifts")
    .update({ status, decided_at: now.toISOString() })
    .eq("id", id)
    .eq("shift_day", shiftDay(now))
    .select(COLUMNS)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data ? toShift(data as ShiftRow) : null;
}
