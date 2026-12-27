import { randomUUID } from "node:crypto";
import { ForbiddenError, isStaff, type Actor } from "./actor.ts";
import { nowIso, type SqlDatabase } from "./sql.ts";
import { isMissingLinkSchema } from "../clients/link-code.ts";

export interface ClientRow {
  id: string;
  user_id: string | null;
  name: string;
  phone: string | null;
  address: string | null;
  email: string | null;
  tier: string;
  total_points: number;
  wa_marketing_opt_in: number;
}

const COLS = "id, user_id, name, phone, address, email, tier, total_points, wa_marketing_opt_in";

/** client_id del usuario de la sesión (reemplaza `clients.user_id = auth.uid()`). */
export async function ownClientId(db: SqlDatabase, userId: string): Promise<string | null> {
  const row = await db.prepare("SELECT id FROM clients WHERE user_id = ?").bind(userId).first<{ id: string }>();
  return row?.id ?? null;
}

/** G1: el cliente ve solo su fila; staff ve cualquiera. */
export async function getClient(db: SqlDatabase, actor: Actor, clientId: string): Promise<ClientRow | null> {
  if (isStaff(actor)) {
    return db.prepare(`SELECT ${COLS} FROM clients WHERE id = ?`).bind(clientId).first<ClientRow>();
  }
  if (actor.kind !== "cliente") throw new ForbiddenError();
  return db
    .prepare(`SELECT ${COLS} FROM clients WHERE id = ? AND user_id = ?`)
    .bind(clientId, actor.userId)
    .first<ClientRow>();
}

export async function getOwnClient(db: SqlDatabase, actor: Actor): Promise<ClientRow | null> {
  if (actor.kind !== "cliente") throw new ForbiddenError();
  return db.prepare(`SELECT ${COLS} FROM clients WHERE user_id = ?`).bind(actor.userId).first<ClientRow>();
}

export async function listClients(db: SqlDatabase, actor: Actor, limit = 100, offset = 0): Promise<ClientRow[]> {
  if (!isStaff(actor)) throw new ForbiddenError();
  const { results } = await db
    .prepare(`SELECT ${COLS} FROM clients ORDER BY created_at DESC LIMIT ? OFFSET ?`)
    .bind(Math.min(Math.max(limit, 1), 500), Math.max(offset, 0))
    .all<ClientRow>();
  return results;
}

/**
 * G2 (handle_new_user): crea la fila del cliente del usuario de la sesión.
 * El user_id sale del actor, nunca del cuerpo de la petición.
 */
export async function createOwnClient(
  db: SqlDatabase,
  actor: Actor,
  input: { id: string; name: string; phone?: string | null; email?: string | null },
): Promise<void> {
  if (actor.kind !== "cliente") throw new ForbiddenError();
  await db
    .prepare("INSERT INTO clients (id, user_id, name, phone, phone_digits, email) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(input.id, actor.userId, input.name, input.phone ?? null, phoneDigits(input.phone), input.email ?? null)
    .run();
}

export interface OwnProfile {
  client: {
    id: string; name: string; phone: string | null; address: string | null; total_points: number; created_at: string; preferred_payment: string | null;
    /** Cuenta única (migración 0046): número propio y si el WhatsApp está vinculado. Sin la migración, null/false. */
    client_number: number | null; whatsapp_linked: boolean;
  };
  ordersTotal: number;
}

/** Perfil del cliente de la sesión: su ficha y cuántos pedidos tiene. */
export async function getOwnProfile(db: SqlDatabase, actor: Actor): Promise<OwnProfile | null> {
  if (actor.kind !== "cliente") throw new ForbiddenError();
  // Las columnas del perfil (distintas de las de la ficha completa): el guard de SQL solo admite interpolar constantes llamadas COLS.
  const COLS = "id, name, phone, address, total_points, created_at, preferred_payment";
  type Base = Omit<OwnProfile["client"], "client_number" | "whatsapp_linked">;
  let client: (Base & { client_number: number | null; phone_verified_at: string | null }) | null;
  try {
    client = await db.prepare(`SELECT ${COLS}, client_number, phone_verified_at FROM clients WHERE user_id = ?`).bind(actor.userId).first();
  } catch (error: unknown) {
    if (!/no such column/i.test(error instanceof Error ? error.message : String(error))) throw error;
    const old = await db.prepare(`SELECT ${COLS} FROM clients WHERE user_id = ?`).bind(actor.userId).first<Base>();
    client = old ? { ...old, client_number: null, phone_verified_at: null } : null;
  }
  if (!client) return null;
  const n = await db.prepare("SELECT COUNT(*) AS n FROM orders WHERE client_id = ?").bind(client.id).first<{ n: number }>();
  const { phone_verified_at, ...rest } = client;
  return { client: { ...rest, whatsapp_linked: Boolean(phone_verified_at) }, ordersTotal: Number(n?.n ?? 0) };
}

/** Forma de pago que el carrito trae elegida (null = sin preferencia). No guarda datos de tarjetas. */
export async function setOwnPreferredPayment(db: SqlDatabase, actor: Actor, value: "Mercado Pago" | "Efectivo" | null): Promise<boolean> {
  if (actor.kind !== "cliente") throw new ForbiddenError();
  if (value !== null && value !== "Mercado Pago" && value !== "Efectivo") throw new Error("Valor inválido");
  // Fijar updated_at evita que el trigger clients_updated_at reescriba la fila, y RETURNING no depende de cómo cuente D1 esa escritura en meta.changes.
  const row = await db
    .prepare("UPDATE clients SET preferred_payment = ?, updated_at = ? WHERE user_id = ? RETURNING id")
    .bind(value, nowIso(), actor.userId)
    .first<{ id: string }>();
  return row !== null;
}

/** Columnas que un cliente puede editar de sí mismo (G3 / protect_client_columns). */
export const CLIENT_EDITABLE = ["name", "phone", "address", "email"] as const;
type ClientEditable = (typeof CLIENT_EDITABLE)[number];
/** Admin además puede tocar tier y el opt-in de marketing. Puntos: solo por ledger. */
export const ADMIN_EDITABLE = [...CLIENT_EDITABLE, "tier", "wa_marketing_opt_in"] as const;
type AdminEditable = (typeof ADMIN_EDITABLE)[number];

export async function updateClient(
  db: SqlDatabase,
  actor: Actor,
  clientId: string,
  patch: Record<string, unknown>,
): Promise<boolean> {
  const allowed: readonly string[] = isStaff(actor) ? ADMIN_EDITABLE : CLIENT_EDITABLE;
  if (!isStaff(actor) && actor.kind !== "cliente") throw new ForbiddenError();
  const forbidden = Object.keys(patch).filter((k) => !allowed.includes(k));
  if (forbidden.length > 0) throw new ForbiddenError(`Campos no editables: ${forbidden.join(", ")}`);

  const keys = Object.keys(patch) as (ClientEditable | AdminEditable)[];
  if (keys.length === 0) return false;
  if (actor.kind === "cliente" && keys.includes("phone")) await assertPhoneEditable(db, actor.userId, patch.phone);
  const values = keys.map((k) => normalize(patch[k]));
  // Los nombres de columna salen de la lista blanca de arriba, nunca del input.
  const sets = keys.map((k) => `${k} = ?`);
  // Un texto editado a mano ya no coincide con la coordenada guardada: el checkout vuelve a pedir la dirección.
  if (keys.includes("address")) sets.push("address_lat = NULL", "address_lng = NULL");
  if (keys.includes("phone")) {
    sets.push("phone_digits = ?");
    values.push(phoneDigits(patch.phone as string | null));
  }
  sets.push("updated_at = ?");
  values.push(nowIso());

  const where = actor.kind === "cliente" ? "id = ? AND user_id = ?" : "id = ?";
  const params = actor.kind === "cliente" ? [clientId, actor.userId] : [clientId];
  if (!keys.includes("phone")) {
    const res = await db.prepare(`UPDATE clients SET ${sets.join(", ")} WHERE ${where}`).bind(...values, ...params).run();
    return res.meta.changes === 1;
  }
  // Cambiar el teléfono borra la verificación (cuenta única, migración 0046) salvo que sean los mismos 10 dígitos, y suelta las conversaciones de
  // WhatsApp de la cuenta (apuntaban al número viejo). Sin la migración las columnas no existen y queda la edición de siempre.
  const newDigits = phoneDigits(patch.phone as string | null);
  try {
    const actorId = "userId" in actor ? actor.userId : null;
    const [, , , res] = await db.batch([
      // Primero la auditoría y las altas pendientes del número viejo: después ya no se sabe cuál era.
      db
        .prepare(
          `INSERT INTO audit_log (id, actor_id, actor_email, action, detail)
           SELECT ?, ?, NULL, 'cliente.verificacion_borrada', json_object('cuenta', clients.id, 'conversaciones',
             json((SELECT json_group_array(w.id) FROM wa_conversations w WHERE w.client_id = clients.id OR w.client_phone IN ('549' || clients.phone_digits, '54' || clients.phone_digits))))
           FROM clients WHERE ${where} AND phone_verified_at IS NOT NULL AND phone_digits IS NOT ?`,
        )
        .bind(randomUUID(), actorId, ...params, newDigits),
      db
        .prepare(
          `UPDATE client_link_codes SET used_at = ?, outcome = 'rejected'
           WHERE code_hash LIKE 'signup:%' AND used_at IS NULL AND conversation_id IN (
             SELECT w.id FROM wa_conversations w JOIN (SELECT phone_digits AS d FROM clients WHERE ${where} AND phone_verified_at IS NOT NULL AND phone_digits IS NOT ?) o ON w.client_phone IN ('549' || o.d, '54' || o.d))`,
        )
        .bind(nowIso(), ...params, newDigits),
      db
        .prepare(`UPDATE wa_conversations SET client_id = NULL WHERE client_id = ? AND EXISTS (SELECT 1 FROM clients WHERE ${where} AND phone_verified_at IS NOT NULL AND phone_digits IS NOT ?)`)
        .bind(clientId, ...params, newDigits),
      db
        .prepare(`UPDATE clients SET ${sets.join(", ")}, phone_verified_at = CASE WHEN phone_digits IS ? THEN phone_verified_at ELSE NULL END WHERE ${where}`)
        .bind(...values, newDigits, ...params),
    ]);
    return res.meta.changes === 1;
  } catch (error: unknown) {
    if (!isMissingLinkSchema(error)) throw error;
    const res = await db.prepare(`UPDATE clients SET ${sets.join(", ")} WHERE ${where}`).bind(...values, ...params).run();
    return res.meta.changes === 1;
  }
}

/** Una ficha atada a Fudo conserva su teléfono: de él depende que el WhatsApp vinculado sea el suyo. Lo cambia el local. */
async function assertPhoneEditable(db: SqlDatabase, userId: string, phone: unknown): Promise<void> {
  const row = await db.prepare("SELECT phone, source, fudo_customer_id FROM clients WHERE user_id = ?").bind(userId).first<{ phone: string | null; source: string | null; fudo_customer_id: number | null }>();
  if (!row || (row.source !== "fudo" && row.fudo_customer_id === null)) return;
  if (phoneDigits(row.phone) === phoneDigits(typeof phone === "string" ? phone : null)) return;
  throw new ForbiddenError("El teléfono de tu cuenta lo cambia el local. Escribile al local para modificarlo.");
}

function normalize(v: unknown): string | number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "string" || typeof v === "number") return v;
  throw new Error("Valor inválido");
}

export function phoneDigits(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, "");
  return digits ? digits.slice(-10) : null;
}
