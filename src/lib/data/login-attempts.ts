import { PIN_LOCK_MS, failureStatement } from "./pin-attempts.ts";
import type { SqlDatabase } from "./sql.ts";

/**
 * Límite de intentos del login con mail y contraseña (admin/staff y portal cliente).
 * Reusa la tabla `courier_pin_attempts` con claves `login-mail:<mail en minúsculas>`:
 * 3 fallos seguidos bloquean la cuenta 30 min y disparan UN mail de recuperación por bloqueo.
 */
export const LOGIN_MAX_FAILURES = 3;
export { LOGIN_BLOCKED_MESSAGE } from "../auth/login-blocked.ts";

export function normalizeLoginEmail(email: string): string {
  return email.trim().toLowerCase();
}
export const loginKey = (email: string) => `login-mail:${normalizeLoginEmail(email)}`;
const mailKey = (email: string) => `login-mail-sent:${normalizeLoginEmail(email)}`;

export async function isLoginLocked(db: SqlDatabase, email: string, now = new Date()): Promise<boolean> {
  const row = await db
    .prepare("SELECT locked_until FROM courier_pin_attempts WHERE key = ?")
    .bind(loginKey(email))
    .first<{ locked_until: string | null }>();
  return !!row?.locked_until && row.locked_until > now.toISOString();
}

/**
 * Cuenta el intento ANTES de verificar la contraseña (UPSERT atómico con RETURNING: dos pedidos
 * simultáneos nunca reciben el mismo número). Devuelve cuántos fallos lleva la clave.
 */
export async function countLoginAttempt(db: SqlDatabase, email: string, now = new Date()): Promise<number> {
  const row = await failureStatement(db, loginKey(email), LOGIN_MAX_FAILURES, now, true).first<{ failures: number }>();
  return row?.failures ?? 1;
}

/** Login correcto: se borra el contador. */
export async function clearLoginAttempts(db: SqlDatabase, email: string): Promise<void> {
  await db.prepare("DELETE FROM courier_pin_attempts WHERE key = ?").bind(loginKey(email)).run();
}

/**
 * Reserva el envío del mail de recuperación: como máximo uno por cuenta cada 30 min.
 * true = este pedido puede enviarlo.
 */
export async function claimResetMail(db: SqlDatabase, email: string, now = new Date()): Promise<boolean> {
  const nowIso = now.toISOString();
  const until = new Date(now.getTime() + PIN_LOCK_MS).toISOString();
  const row = await db
    .prepare(
      `INSERT INTO courier_pin_attempts (key, failures, window_start, locked_until) VALUES (?, 1, ?, ?)
       ON CONFLICT (key) DO UPDATE SET failures = failures + 1, window_start = excluded.window_start, locked_until = excluded.locked_until
       WHERE courier_pin_attempts.locked_until IS NULL OR courier_pin_attempts.locked_until <= ?
       RETURNING key`,
    )
    .bind(mailKey(email), nowIso, until, nowIso)
    .first<{ key: string }>();
  return row !== null;
}
