/**
 * Bienvenida del personal nuevo: link para crear la contraseña y envío del mail.
 * Better Auth fija el vencimiento del reset en la config (15 min) y no lo deja cambiar por llamada, así que acá se
 * guarda el mismo token (`reset-password:<token>`) con vencimiento propio; el canje (/reset-password/<token>) es el de siempre.
 */
import { randomBytes } from "node:crypto";
import { resetRedirectFor } from "../auth/login-paths.ts";
import { STAFF_ROLE_LABELS, normalizeStaffRole } from "../auth/permissions.ts";
import { WELCOME_TTL_HOURS } from "../auth/welcome-email.ts";
import { requireStaff, type Actor } from "./actor.ts";
import type { Auth } from "./auth.ts";
import type { SqlDatabase } from "./sql.ts";

export interface WelcomeMessage {
  to: string;
  name: string;
  roleLabel: string;
  url: string;
}

/** Entrega el mail; tira si no hay proveedor o falla el envío. */
export type WelcomeMailer = (message: WelcomeMessage) => Promise<void>;

export type WelcomeResult = { ok: true } | { ok: false; status: 400 | 404; error: string };

interface Row {
  id: string;
  name: string | null;
  email: string;
  role: string;
  staff_role: string | null;
  banned: number | boolean | null;
}

export async function issueWelcomeUrl(auth: Auth, userId: string): Promise<string> {
  const ctx = await auth.$context;
  const token = randomBytes(18).toString("base64url");
  await ctx.internalAdapter.createVerificationValue({
    value: userId,
    identifier: `reset-password:${token}`,
    expiresAt: new Date(Date.now() + WELCOME_TTL_HOURS * 3600_000),
  });
  const callback = encodeURIComponent(resetRedirectFor({ role: "admin" }));
  return `${ctx.baseURL}/reset-password/${token}?callbackURL=${callback}`;
}

/**
 * Manda la bienvenida a un usuario del personal. Solo cuentas con role 'admin' (nunca repartidores ni clientes)
 * y no bloqueadas. Quien llama ya comprobó que es dueño (ver src/lib/staff-users/api.ts).
 */
export async function sendStaffWelcome(
  db: SqlDatabase, auth: Auth, actor: Actor, id: string, mailer: WelcomeMailer,
): Promise<WelcomeResult> {
  requireStaff(actor);
  const row = await db
    .prepare(`SELECT id, name, email, role, staff_role, banned FROM "user" WHERE id = ?`)
    .bind(id)
    .first<Row>();
  if (!row) return { ok: false, status: 404, error: "Usuario no encontrado." };
  if (row.role === "repartidor") return { ok: false, status: 400, error: "Los repartidores entran con PIN: no reciben mail." };
  if (row.role !== "admin") return { ok: false, status: 404, error: "Usuario no encontrado." };
  if (row.banned === 1 || row.banned === true) return { ok: false, status: 400, error: "El usuario está bloqueado." };
  const url = await issueWelcomeUrl(auth, row.id);
  await mailer({
    to: row.email,
    name: row.name ?? "",
    roleLabel: STAFF_ROLE_LABELS[normalizeStaffRole(row.staff_role)],
    url,
  });
  return { ok: true };
}
