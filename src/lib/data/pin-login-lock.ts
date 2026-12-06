import { isDemoMode } from "../demo/mode.ts";
import { getDb } from "./db.ts";
import { PIN_MAX_FAILURES, failureStatement } from "./pin-attempts.ts";
import type { SqlDatabase } from "./sql.ts";

/**
 * Bloqueo del login por PIN de repartidor, previo a la sesión (no hay actor).
 * Claves por ip y por dispositivo (nunca el PIN) sobre courier_pin_attempts;
 * reutiliza el UPSERT atómico y las constantes de pin-attempts.ts. A diferencia
 * de pin-attempts, no usa la clave global: un bloqueo global dejaría afuera a todos.
 * Uso interno de la ruta de login; no se expone en la capa pública de datos.
 */

export interface PinLockState {
  locked: boolean;
  retryAfterSec: number;
}

const UNLOCKED: PinLockState = { locked: false, retryAfterSec: 0 };

export async function isLocked(db: SqlDatabase, key: string, now = new Date()): Promise<PinLockState> {
  const row = await db.prepare("SELECT locked_until FROM courier_pin_attempts WHERE key = ?").bind(key).first<{ locked_until: string | null }>();
  const until = row?.locked_until ? Date.parse(row.locked_until) : NaN;
  if (!Number.isFinite(until) || until <= now.getTime()) return UNLOCKED;
  return { locked: true, retryAfterSec: Math.ceil((until - now.getTime()) / 1000) };
}

/** Bloqueo más largo entre varias claves. */
export async function lockedAmong(db: SqlDatabase, keys: string[], now = new Date()): Promise<PinLockState> {
  let worst = UNLOCKED;
  for (const key of keys) {
    const s = await isLocked(db, key, now);
    if (s.retryAfterSec > worst.retryAfterSec) worst = s;
  }
  return worst;
}

/** Registra un fallo (atómico) en cada clave; PIN_MAX_FAILURES en la ventana bloquea. */
export async function recordFailure(db: SqlDatabase, keys: string[], now = new Date()): Promise<void> {
  if (keys.length === 0) return;
  await db.batch(keys.map((k) => failureStatement(db, k, PIN_MAX_FAILURES, now)));
}

export async function clear(db: SqlDatabase, keys: string[]): Promise<void> {
  for (const key of keys) await db.prepare("DELETE FROM courier_pin_attempts WHERE key = ?").bind(key).run();
}

export const loginPinKeys = (ip: string, deviceId?: string): string[] =>
  deviceId ? [`login-pin:ip:${ip}`, `login-pin:dev:${deviceId}`] : [`login-pin:ip:${ip}`];

export function lockedMessage(retryAfterSec: number): string {
  const min = Math.max(1, Math.ceil(retryAfterSec / 60));
  return `Demasiados intentos. Probá de nuevo en ${min} ${min === 1 ? "minuto" : "minutos"}.`;
}

export interface LoginLock {
  check(): Promise<PinLockState>;
  fail(): Promise<void>;
  ok(): Promise<void>;
}

/** Fachada para la ruta: resuelve el binding D1; en modo demo no bloquea. */
export async function courierLoginLock(ip: string, deviceId?: string): Promise<LoginLock> {
  if (isDemoMode()) return { check: async () => UNLOCKED, fail: async () => {}, ok: async () => {} };
  const db = await getDb();
  const keys = loginPinKeys(ip, deviceId);
  return { check: () => lockedAmong(db, keys), fail: () => recordFailure(db, keys), ok: () => clear(db, successClearKeys(keys)) };
}

/**
 * Un login correcto limpia solo la clave del dispositivo: la de IP vence con su
 * ventana, así un PIN válido no reinicia el contador de la IP (fuerza bruta con un PIN propio).
 */
export const successClearKeys = (keys: string[]): string[] => keys.filter((k) => !k.startsWith("login-pin:ip:"));
