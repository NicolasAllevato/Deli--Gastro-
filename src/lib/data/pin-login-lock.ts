import { systemActor } from "./actor.ts";
import { recordAudit } from "./audit-log.ts";
import { isDemoMode } from "../demo/mode.ts";
import { getDb } from "./db.ts";
import { PIN_WINDOW_MS } from "./pin-attempts.ts";
import type { SqlDatabase, SqlStatement } from "./sql.ts";

/**
 * Bloqueo del login por PIN de repartidor, previo a la sesión (no hay actor).
 * Reserva atómica: cada intento suma ANTES de verificar el PIN (así N pedidos en
 * paralelo no pasan el tope) y el login correcto devuelve lo reservado.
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

const UNLOCKED: PinLockState = { locked: false, retryAfterSec: 0 };

export const ipKey = (ip: string): string => `login-pin:ip:${ip}`;
export const deviceKey = (id: string): string => `login-pin:dev:${id}`;

interface Row { key: string; failures: number; locked_until: string | null }
interface Slot { key: string; rule: KeyRule; lockUntil: string }

function slotsFor(ip: string, deviceId: string | undefined, now: Date): Slot[] {
  const mk = (key: string, rule: KeyRule): Slot => ({ key, rule, lockUntil: new Date(now.getTime() + rule.lockMs).toISOString() });
  return [mk(ipKey(ip), IP_RULE), ...(deviceId ? [mk(deviceKey(deviceId), DEVICE_RULE)] : []), mk(GLOBAL_KEY, GLOBAL_RULE)];
}

/** UPSERT atómico: suma un intento; el bloqueo vigente no se extiende (evita bloquear a otro para siempre). */
function reserveStatement(db: SqlDatabase, s: Slot, now: Date): SqlStatement {
  const nowIso = now.toISOString();
  const windowStart = new Date(now.getTime() - PIN_WINDOW_MS).toISOString();
  return db
    .prepare(
      `INSERT INTO courier_pin_attempts (key, failures, window_start, locked_until) VALUES (?, 1, ?, ?)
       ON CONFLICT (key) DO UPDATE SET
         failures     = CASE WHEN window_start < ? THEN 1 ELSE failures + 1 END,
         window_start = CASE WHEN window_start < ? THEN ? ELSE window_start END,
         locked_until = CASE
           WHEN locked_until IS NOT NULL AND locked_until > ? THEN locked_until
           WHEN (CASE WHEN window_start < ? THEN 1 ELSE failures + 1 END) >= ? THEN ?
           ELSE locked_until END`,
    )
    .bind(s.key, nowIso, s.rule.max <= 1 ? s.lockUntil : null, windowStart, windowStart, nowIso, nowIso, windowStart, s.rule.max, s.lockUntil);
}

/**
 * Suma un intento en ip, dispositivo y global y dice si hay que cortar con 429.
 * Corta si alguna clave tiene un bloqueo vigente que no activó este mismo intento.
 */
export async function reserve(db: SqlDatabase, ip: string, deviceId?: string, now = new Date()): Promise<PinLockState> {
  const slots = slotsFor(ip, deviceId, now);
  await db.batch(slots.map((s) => reserveStatement(db, s, now)));
  const rows: Row[] = [];
  for (const s of slots) {
    const row = await db.prepare("SELECT key, failures, locked_until FROM courier_pin_attempts WHERE key = ?").bind(s.key).first<Row>();
    if (row) rows.push(row);
  }
  const nowIso = now.toISOString();
  let retryAfterSec = 0;
  let globalTripped = false;
  for (const s of slots) {
    const row = rows.find((r) => r.key === s.key);
    const until = row?.locked_until;
    if (!until || until <= nowIso) continue;
    // Lo activó este intento solo si es exactamente el que llegó al máximo y la hora de bloqueo es la propia.
    if (until === s.lockUntil && row.failures === s.rule.max) {
      if (s.key === GLOBAL_KEY) globalTripped = true; // lo activó este intento: todavía se verifica
      continue;
    }
    retryAfterSec = Math.max(retryAfterSec, Math.ceil((Date.parse(until) - now.getTime()) / 1000));
  }
  return retryAfterSec > 0 ? { locked: true, retryAfterSec, globalTripped } : { ...UNLOCKED, globalTripped };
}

/** PIN correcto: borra el dispositivo y devuelve el intento reservado a ip y global (sin bajar de 0). */
export async function release(db: SqlDatabase, ip: string, deviceId?: string): Promise<void> {
  const stmts = [
    db.prepare("UPDATE courier_pin_attempts SET failures = MAX(failures - 1, 0) WHERE key IN (?, ?)").bind(ipKey(ip), GLOBAL_KEY),
  ];
  if (deviceId) stmts.push(db.prepare("DELETE FROM courier_pin_attempts WHERE key = ?").bind(deviceKey(deviceId)));
  await db.batch(stmts);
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
