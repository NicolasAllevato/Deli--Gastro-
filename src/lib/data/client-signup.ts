/**
 * Alta pública de clientes del portal. Crea la cuenta con Better Auth (rol "cliente": `role`, `staff_role` y
 * `permissions` son input:false, el cuerpo del alta solo lleva nombre, email y contraseña) y su ficha en `clients`.
 * El mail de confirmación sale solo (`sendOnSignUp`); hasta confirmar no se abre sesión.
 *
 * Sin enumeración de emails: si el email ya existe, Better Auth devuelve un usuario sintético que no está en la
 * base; se responde igual que un alta nueva y no se toca nada.
 *
 * Teléfono repetido: NO se vincula a una ficha existente. Un teléfono no verificado no prueba que sea del que se
 * registra; vincular le daría el historial, puntos y dirección de otra persona (sobre todo en clientes de Fudo).
 * Web y WhatsApp ya conviven con fichas distintas por teléfono (clientIdsWithPhone).
 */
import { randomUUID } from "node:crypto";
import { normalizeArPhone, type ClientSignupInput } from "../clients/signup-schema.ts";
import type { Auth } from "./auth.ts";
import { phoneDigits } from "./clients.ts";
import { nowIso, type SqlDatabase } from "./sql.ts";

export type ClientSignupResult = { ok: true } | { ok: false; status: 400 | 500; error: string };

export interface RegisterOptions {
  /** Saca el envío del mail de la respuesta (waitUntil). Sin él se espera. */
  background?: (task: Promise<unknown>) => void;
}

export async function registerClient(
  db: SqlDatabase, auth: Auth, input: ClientSignupInput, opts: RegisterOptions = {},
): Promise<ClientSignupResult> {
  const name = `${input.nombre} ${input.apellido}`.trim();
  let userId: string;
  try {
    const created = await auth.api.signUpEmail({ body: { name, email: input.email, password: input.password, callbackURL: "/cliente" } });
    userId = created.user.id;
  } catch (error: unknown) {
    console.error("[registro] alta de cuenta", error instanceof Error ? error.message : "error");
    return { ok: false, status: 400, error: "No pudimos crear la cuenta. Revisá los datos e intentá de nuevo." };
  }

  const real = await db.prepare(`SELECT id FROM "user" WHERE id = ?`).bind(userId).first<{ id: string }>();
  if (!real) return { ok: true }; // email ya registrado: misma respuesta que un alta nueva

  const phone = normalizeArPhone(input.telefono);
  try {
    const now = nowIso();
    await db
      .prepare(
        "INSERT INTO clients (id, user_id, name, phone, phone_digits, address, email, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'app', ?, ?)",
      )
      .bind(randomUUID(), userId, name, phone, phoneDigits(phone), input.direccion, input.email, now, now)
      .run();
  } catch (error: unknown) {
    console.error("[registro] ficha del cliente", error instanceof Error ? error.message : "error");
    // Sin ficha la cuenta quedaría huérfana: se deshace el alta (las filas de sesión/cuenta caen en cascada).
    await db.prepare(`DELETE FROM "user" WHERE id = ? AND role = 'cliente'`).bind(userId).run();
    return { ok: false, status: 500, error: "No pudimos crear la cuenta. Intentá de nuevo en unos minutos." };
  }

  // El mail sale recién ahora que la ficha existe: un rollback no deja un link a un usuario borrado.
  const send = auth.api
    .sendVerificationEmail({ body: { email: input.email, callbackURL: "/cliente" } })
    .catch((error: unknown) => console.error("[registro] mail de confirmación", error instanceof Error ? error.message : "error"));
  if (opts.background) opts.background(send);
  else await send;
  return { ok: true };
}
