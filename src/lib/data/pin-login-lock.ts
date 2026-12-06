import { requireStaff, systemActor, type Actor } from "./actor.ts";
import { recordAudit } from "./audit-log.ts";
import { isDemoMode } from "../demo/mode.ts";
import { getDb } from "./db.ts";
import { PIN_WINDOW_MS } from "./pin-attempts.ts";
import type { SqlDatabase, SqlStatement } from "./sql.ts";

/**
 * Bloqueo del login por PIN de repartidor, previo a la sesión (no hay actor).
 * Reserva atómica: cada intento suma ANTES de verificar el PIN (así N pedidos en
 * paralelo no pasan el tope) y el login correcto devuelve lo reservado.
 * Un pedido rechazado por un bloqueo de ip/dispositivo no suma al contador global
 * (un atacante ya bloqueado no alimenta el bloqueo de todos).
 * Claves (nunca el PIN) sobre courier_pin_attempts; uso interno de la ruta de login.
 */

export interface PinLockState {
  locked: boolean;
  retryAfterSec: number;
  /** El intento actual fue el que activó el tope global (para avisar al admin una sola vez). */
  globalTripped?: boolean;
}

interface KeyRule { max: number; lockMs: number }

export const IP_RULE: KeyRule = { max: 15, lockMs: 10 * 60_000 };
export const DEVICE_RULE: KeyRule = { max: 3, lockMs: 30 * 60_000 };
export const GLOBAL_RULE: KeyRule = { max: 30, lockMs: 15 * 60_000 };
export const GLOBAL_KEY = "login-pin:global";
export const LOGIN_KEY_PREFIX = "login-pin:";

const UNLOCKED: PinLockState = { locked: false, retryAfterSec: 0 };

export const ipKey = (ip: string): string => `login-pin:ip:${ip}`;
export const deviceKey = (id: string): string => `login-pin:dev:${id}`;

interface Row { key: string; failures: number; locked_until: string | null }
interface Slot { key: string; rule: KeyRule; lockUntil: string }

function slotOf(key: string, rule: KeyRule, now: Date): Slot {
  return { key, rule, lockUntil: new Date(now.getTime() + rule.lockMs).toISOString() };
}

/**
 * UPSERT atómico: suma un intento. Si la ventana o el bloqueo ya vencieron, arranca de cero
 * (failures = 1, ventana nueva). Un bloqueo vigente no se extiende (nadie queda bloqueado para siempre).
 */
function reserveStatement(db: SqlDatabase, s: Slot, now: Date): SqlStatement {
  const nowIso = now.toISOString();
  const windowStart = new Date(now.getTime() - PIN_WINDOW_MS).toISOString();
  return db
    .prepare(
      `INSERT INTO courier_pin_attempts (key, failures, window_start, locked_until) VALUES (?, 1, ?, NULL)
       ON CONFLICT (key) DO UPDATE SET
         failures     = CASE WHEN window_start < ? OR locked_until <= ? THEN 1 ELSE failures + 1 END,
         window_start = CASE WHEN window_start < ? OR locked_until <= ? THEN ? ELSE window_start END,
         locked_until = CASE
           WHEN locked_until > ? THEN locked_until
           WHEN window_start < ? OR locked_until <= ? THEN NULL
           WHEN failures + 1 >= ? THEN ?
           ELSE locked_until END`,
    )
    .bind(s.key, nowIso, windowStart, nowIso, windowStart, nowIso, nowIso, nowIso, windowStart, nowIso, s.rule.max, s.lockUntil);
}

async function reserveSlots(db: SqlDatabase, slots: Slot[], now: Date): Promise<Row[]> {
  await db.batch(slots.map((s) => reserveStatement(db, s, now)));
  const rows: Row[] = [];
  for (const s of slots) {
    const row = await db.prepare("SELECT key, failures, locked_until FROM courier_pin_attempts WHERE key = ?").bind(s.key).first<Row>();
    if (row) rows.push(row);
  }
  return rows;
}

/** Segundos de bloqueo que rechazan este intento (0 = ninguno) y si el intento activó alguna clave. */
function judge(slots: Slot[], rows: Row[], now: Date): { retryAfterSec: number; tripped: string[] } {
  const nowIso = now.toISOString();
  let retryAfterSec = 0;
  const tripped: string[] = [];
  for (const s of slots) {
    const row = rows.find((r) => r.key === s.key);
    const until = row?.locked_until;
    if (!row || !until || until <= nowIso) continue;
    // Lo activó este intento solo si es exactamente el que llegó al máximo y la hora de bloqueo es la propia.
    if (until === s.lockUntil && row.failures === s.rule.max) {
      tripped.push(s.key);
      continue;
    }
    retryAfterSec = Math.max(retryAfterSec, Math.ceil((Date.parse(until) - now.getTime()) / 1000));
  }
  return { retryAfterSec, tripped };
}

/**
 * Suma un intento en ip y dispositivo; si no lo frenan, también en el global. Dice si hay que cortar con 429.
 */
export async function reserve(db: SqlDatabase, ip: string, deviceId?: string, now = new Date()): Promise<PinLockState> {
  const local = [slotOf(ipKey(ip), IP_RULE, now), ...(deviceId ? [slotOf(deviceKey(deviceId), DEVICE_RULE, now)] : [])];
  const localVerdict = judge(local, await reserveSlots(db, local, now), now);
  if (localVerdict.retryAfterSec > 0) return { locked: true, retryAfterSec: localVerdict.retryAfterSec, globalTripped: false };

  const global = [slotOf(GLOBAL_KEY, GLOBAL_RULE, now)];
  const globalVerdict = judge(global, await reserveSlots(db, global, now), now);
  const globalTripped = globalVerdict.tripped.includes(GLOBAL_KEY);
  if (globalVerdict.retryAfterSec > 0) return { locked: true, retryAfterSec: globalVerdict.retryAfterSec, globalTripped };
  return { ...UNLOCKED, globalTripped };
}

/** Un login válido no cuenta como fallo para la IP ni el global: se les devuelve el intento reservado. */
export async function release(db: SqlDatabase, ip: string, deviceId?: string): Promise<void> {
  const stmts = [
    db.prepare("UPDATE courier_pin_attempts SET failures = MAX(failures - 1, 0) WHERE key IN (?, ?)").bind(ipKey(ip), GLOBAL_KEY),
  ];
  if (deviceId) stmts.push(db.prepare("DELETE FROM courier_pin_attempts WHERE key = ?").bind(deviceKey(deviceId)));
  await db.batch(stmts);
}

export interface UnlockedBy { id: string; email: string | null }

/** Acción del admin: destraba el ingreso por PIN de todos (borra todas las claves de login) y deja constancia. */
export async function unlockLoginPins(db: SqlDatabase, actor: Actor, by: UnlockedBy): Promise<number> {
  requireStaff(actor);
  const res = await db.prepare("DELETE FROM courier_pin_attempts WHERE key LIKE ?").bind(`${LOGIN_KEY_PREFIX}%`).run();
  const cleared = res.meta.changes;
  await recordAudit(db, actor, { actorId: by.id, actorEmail: by.email, action: "courier_pin.unlock", detail: { cleared } });
  return cleared;
}

export function lockedMessage(retryAfterSec: number): string {
  const min = Math.max(1, Math.ceil(retryAfterSec / 60));
  return `Demasiados intentos. Pedile al local que te habilite o probá en ${min} ${min === 1 ? "minuto" : "minutos"}.`;
}

export interface LoginLock {
  reserve(): Promise<PinLockState>;
  success(): Promise<void>;
}

/** Fachada para la ruta: resuelve el binding D1; en modo demo no bloquea. Avisa en audit_log cuando salta el tope global. */
export async function courierLoginLock(ip: string, deviceId?: string): Promise<LoginLock> {
  if (isDemoMode()) return { reserve: async () => UNLOCKED, success: async () => {} };
  const db = await getDb();
  return {
    reserve: async () => {
      const state = await reserve(db, ip, deviceId);
      if (state.globalTripped) {
        await recordAudit(db, systemActor("login-pin-lock"), {
          actorId: null,
          actorEmail: null,
          action: "courier_pin.global_lock",
          detail: { max: GLOBAL_RULE.max, lockMin: GLOBAL_RULE.lockMs / 60_000 },
        });
      }
      return state;
    },
    success: () => release(db, ip, deviceId),
  };
}

/** Fachada para la ruta del admin «Destrabar ingreso por PIN». */
export async function unlockCourierLogin(actor: Actor, by: UnlockedBy): Promise<number> {
  requireStaff(actor);
  return unlockLoginPins(await getDb(), actor, by);
}
