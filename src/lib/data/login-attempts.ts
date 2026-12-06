import { PIN_LOCK_MS, failureStatement } from "./pin-attempts.ts";
import type { SqlDatabase } from "./sql.ts";

/**
 * Límite de intentos del login con mail y contraseña (admin/staff y portal cliente).
 * Reusa la tabla `courier_pin_attempts` con claves `login-mail:<mail en minúsculas>`:
 * 3 fallos seguidos bloquean la cuenta 30 min y disparan UN mail de recuperación por bloqueo.
 */
export const LOGIN_MAX_FAILURES = 3;
export { LOGIN_BLOCKED_MESSAGE } from "../auth/login-blocked.ts";

/** Tope por mail (sumando todas las IP) dentro de la ventana de 15 min: bloquea y dispara el mail de recuperación. */
export const LOGIN_ANY_MAX_FAILURES = 10;

export function normalizeLoginEmail(email: string): string {
  return email.trim().toLowerCase();
}
/** Contador por mail + IP: quien adivina no puede bloquear a otra persona desde otra IP. */
export const UNKNOWN_IP = "unknown";
/** Sin IP confiable (Workers sin cf-connecting-ip) no se usa la IP: contador propio por mail, máx. 3. */
export const loginKey = (email: string, ip: string) =>
  ip === UNKNOWN_IP ? `login-mail-noip:${normalizeLoginEmail(email)}` : `login-mail:${normalizeLoginEmail(email)}:${ip}`;
const anyKey = (email: string) => `login-mail-any:${normalizeLoginEmail(email)}`;
const mailKey = (email: string) => `login-mail-sent:${normalizeLoginEmail(email)}`;

export interface LoginCounts {
  pair: number;
  any: number;
}

/** Bloqueo de la clave mail+IP (el tope por mail solo NO bloquea contraseñas correctas, ver releaseAnyAttempt). */
export async function isLoginLocked(db: SqlDatabase, email: string, ip: string, now = new Date()): Promise<boolean> {
  const row = await db
    .prepare("SELECT locked_until FROM courier_pin_attempts WHERE key = ?")
    .bind(loginKey(email, ip))
    .first<{ locked_until: string | null }>();
  return !!row?.locked_until && row.locked_until > now.toISOString();
}

/**
 * Cuenta el intento ANTES de verificar la contraseña (UPSERT atómico con RETURNING: dos pedidos
 * simultáneos nunca reciben el mismo número). Devuelve los fallos de mail+IP y del mail solo.
 */
export async function countLoginAttempt(db: SqlDatabase, email: string, ip: string, now = new Date()): Promise<LoginCounts> {
  const pair = await failureStatement(db, loginKey(email, ip), LOGIN_MAX_FAILURES, now, true).first<{ failures: number }>();
  const any = await failureStatement(db, anyKey(email), LOGIN_ANY_MAX_FAILURES, now, true).first<{ failures: number }>();
  return { pair: pair?.failures ?? 1, any: any?.failures ?? 1 };
}

/** Login correcto: se borra el contador de mail+IP (el del mail solo vence por su ventana). */
export async function clearLoginAttempts(db: SqlDatabase, email: string, ip: string): Promise<void> {
  await db.prepare("DELETE FROM courier_pin_attempts WHERE key = ?").bind(loginKey(email, ip)).run();
}

/**
 * Login real: el tope por mail solo cuenta fallos, así que se descuenta el intento previo
 * y, si ese mismo intento fue el que lo bloqueó (`tripped`), se levanta el bloqueo.
 */
export async function releaseAnyAttempt(db: SqlDatabase, email: string, tripped: boolean): Promise<void> {
  await db
    .prepare(
      "UPDATE courier_pin_attempts SET failures = max(failures - 1, 0), locked_until = CASE WHEN ? = 1 THEN NULL ELSE locked_until END WHERE key = ?",
    )
    .bind(tripped ? 1 : 0, anyKey(email))
    .run();
}

/** Contraseña restablecida: se borran todos los contadores del mail (cualquier IP). No toca el tope de mails. */
export async function clearAllLoginAttempts(db: SqlDatabase, email: string): Promise<void> {
  const prefix = `login-mail:${normalizeLoginEmail(email)}:`;
  await db.batch([
    db.prepare("DELETE FROM courier_pin_attempts WHERE key = ?").bind(`login-mail-noip:${normalizeLoginEmail(email)}`),
    db.prepare("DELETE FROM courier_pin_attempts WHERE substr(key, 1, length(?)) = ?").bind(prefix, prefix),
    db.prepare("DELETE FROM courier_pin_attempts WHERE key = ?").bind(anyKey(email)),
  ]);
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

/** Topes del envío automático de mails de recuperación (anti-bombardeo): por IP y global, por hora. */
export const RESET_MAIL_IP_MAX = 3;
export const RESET_MAIL_GLOBAL_MAX = 50;
const MAIL_QUOTA_WINDOW_MS = 60 * 60_000;

async function takeQuota(db: SqlDatabase, key: string, max: number, now: Date): Promise<boolean> {
  const nowIso = now.toISOString();
  const windowStart = new Date(now.getTime() - MAIL_QUOTA_WINDOW_MS).toISOString();
  const row = await db
    .prepare(
      `INSERT INTO courier_pin_attempts (key, failures, window_start) VALUES (?, 1, ?)
       ON CONFLICT (key) DO UPDATE SET
         failures     = CASE WHEN window_start < ? THEN 1 ELSE failures + 1 END,
         window_start = CASE WHEN window_start < ? THEN ? ELSE window_start END
       RETURNING failures`,
    )
    .bind(key, nowIso, windowStart, windowStart, nowIso)
    .first<{ failures: number }>();
  return (row?.failures ?? 1) <= max;
}

/** Reserva un envío: 1 por mail cada 30 min, 3 por IP por hora y 50 globales por hora. */
export async function claimResetMailQuota(db: SqlDatabase, email: string, ip: string, now = new Date()): Promise<boolean> {
  if (!(await claimResetMail(db, email, now))) return false;
  if (!(await takeQuota(db, `login-mail-sent-ip:${ip}`, RESET_MAIL_IP_MAX, now))) return false;
  return takeQuota(db, "login-mail-sent-global", RESET_MAIL_GLOBAL_MAX, now);
}
