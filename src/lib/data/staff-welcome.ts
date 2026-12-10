/**
 * Bienvenida del personal nuevo: link para crear la contraseña y envío del mail.
 * Better Auth fija el vencimiento del reset en la config (15 min) y no lo deja cambiar por llamada, así que acá se
 * guarda el mismo token (`reset-password:<token>`) con vencimiento propio; el canje (/reset-password/<token>) es el de siempre.
 * Los 72 h valen solo mientras la persona no eligió contraseña (`welcome_pending`); después, la recuperación normal.
 */
import { randomBytes } from "node:crypto";
import { editViolation, isSuperOwnerEmail, type RuleTarget } from "../auth/owner-rules.ts";
import { resetRedirectFor } from "../auth/login-paths.ts";
import { STAFF_ROLE_LABELS, normalizeStaffRole } from "../auth/permissions.ts";
import { WELCOME_TTL_HOURS, type WelcomeMessage } from "../auth/welcome-email.ts";
import type { Actor } from "./actor.ts";
import type { Auth } from "./auth.ts";
import { revokeResetTokensStatement } from "./reset-tokens.ts";
import { findUserRow, resolveActor, type StaffRulesOptions } from "./staff-users.ts";
import type { SqlDatabase } from "./sql.ts";

/** Entrega el mail; tira si no hay proveedor o falla el envío. */
export type WelcomeMailer = (message: WelcomeMessage) => Promise<void>;

export type WelcomeResult = { ok: true } | { ok: false; status: 400 | 403 | 404 | 409; error: string };

const fail = (status: 400 | 403 | 404 | 409, error: string): WelcomeResult => ({ ok: false, status, error });

export async function issueWelcomeUrl(auth: Auth, userId: string): Promise<{ url: string; identifier: string }> {
  const ctx = await auth.$context;
  const token = randomBytes(18).toString("base64url");
  const identifier = `reset-password:${token}`;
  await ctx.internalAdapter.createVerificationValue({
    value: userId,
    identifier,
    expiresAt: new Date(Date.now() + WELCOME_TTL_HOURS * 3600_000),
  });
  const callback = encodeURIComponent(resetRedirectFor({ role: "admin" }));
  return { url: `${ctx.baseURL}/reset-password/${token}?callbackURL=${callback}`, identifier };
}

/**
 * Manda la bienvenida a un usuario del personal. Aplica las reglas de edición de updateStaffUser (dueños solo por el
 * principal), nunca sobre uno mismo, y solo a cuentas role 'admin', activas y sin contraseña propia todavía.
 * Un link nuevo anula los anteriores; si el envío falla, el link recién creado se borra y el error se propaga.
 */
export async function sendStaffWelcome(
  db: SqlDatabase, auth: Auth, actor: Actor, id: string, mailer: WelcomeMailer, opts: StaffRulesOptions = { superOwnerEmail: null },
): Promise<WelcomeResult> {
  const rules = await resolveActor(db, actor, opts);
  if (rules.id !== null && rules.id === id) return fail(400, "No podés mandarte la bienvenida a vos mismo.");
  const row = await findUserRow(db, id);
  if (!row) return fail(404, "Usuario no encontrado.");
  if (row.role === "repartidor") return fail(400, "Los repartidores entran con PIN: no reciben mail.");
  if (row.role !== "admin") return fail(404, "Usuario no encontrado.");

  const staffRole = normalizeStaffRole(row.staff_role);
  const target: RuleTarget = { id, staffRole, isSuper: staffRole === "admin" && isSuperOwnerEmail(row.email, opts.superOwnerEmail) };
  const violation = editViolation(rules, target, {});
  if (violation) return fail(violation.status, violation.error);
  if (row.banned === 1 || row.banned === true) return fail(400, "El usuario está bloqueado.");
  if (!row.welcome_pending) return fail(409, "Ya tiene contraseña; que use «¿Olvidaste tu contraseña?».");

  await revokeResetTokensStatement(db, id).run();
  const { url, identifier } = await issueWelcomeUrl(auth, id);
  try {
    await mailer({ to: row.email, name: row.name ?? "", roleLabel: STAFF_ROLE_LABELS[staffRole], url });
  } catch (e) {
    await db.prepare(`DELETE FROM "verification" WHERE identifier = ?`).bind(identifier).run();
    throw e;
  }
  return { ok: true };
}
