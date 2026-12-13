/**
 * «Mis direcciones» del cliente (migración 0043). Toda consulta sale del user_id de la sesión: un id ajeno responde igual que uno
 * inexistente. `clients.address*` es el espejo de la principal y se reescribe en el MISMO lote que cada cambio.
 */
import { randomUUID } from "node:crypto";
import { addressKey, labelOrDefault, MAX_SAVED_ADDRESSES, type SavedAddressView } from "../client-addresses-schema.ts";
import { formatAddressText, normalizeAddressForm, type AddressForm } from "../client-address.ts";
import { ForbiddenError, type Actor } from "./actor.ts";
import { ownClientId } from "./clients.ts";
import { nowIso, type SqlDatabase, type SqlStatement } from "./sql.ts";

interface Row {
  id: string;
  label: string;
  street: string;
  number: string;
  floor: string;
  between_streets: string;
  locality: string;
  notes: string;
  address: string;
  lat: number;
  lng: number;
  is_default: number;
}

const COLS = "id, label, street, number, floor, between_streets, locality, notes, address, lat, lng, is_default";

const formOf = (r: Row): AddressForm => ({ street: r.street, number: r.number, floor: r.floor, between: r.between_streets, locality: r.locality, notes: r.notes });
const viewOf = (r: Row): SavedAddressView => ({ id: r.id, label: r.label, form: formOf(r), text: r.address, lat: Number(r.lat), lng: Number(r.lng), isDefault: Number(r.is_default) === 1 });

const mirrorCol = (expr: string): string => `(SELECT ${expr} FROM client_addresses a WHERE a.client_id = clients.id AND a.is_default = 1)`;
/** Copia la principal a la ficha (o la vacía si no queda ninguna). Solo fichas con sesión y de la app: nunca las de Fudo. */
const MIRROR_SQL = `UPDATE clients SET
  address = ${mirrorCol("a.address")}, address_street = ${mirrorCol("a.street")}, address_number = ${mirrorCol("a.number")},
  address_floor = ${mirrorCol("NULLIF(a.floor, '')")}, address_between = ${mirrorCol("NULLIF(a.between_streets, '')")},
  address_locality = ${mirrorCol("a.locality")}, address_notes = ${mirrorCol("NULLIF(a.notes, '')")},
  address_lat = ${mirrorCol("a.lat")}, address_lng = ${mirrorCol("a.lng")}
WHERE id = ? AND user_id IS NOT NULL AND source = 'app'`;
/** Si no quedó principal, lo es la usada más recientemente o, si ninguna se usó, la más nueva. */
const PROMOTE_SQL = `UPDATE client_addresses SET is_default = 1
WHERE id = (SELECT id FROM client_addresses WHERE client_id = ? ORDER BY COALESCE(last_used_at, '') DESC, created_at DESC, rowid DESC LIMIT 1)
  AND NOT EXISTS (SELECT 1 FROM client_addresses WHERE client_id = ? AND is_default = 1)`;

// El conteo va DENTRO de la sentencia: dos altas simultáneas no pasan el tope (SQLite serializa las escrituras).
// Lo mismo el dueño: si la cuenta se dio de baja mientras tanto, la dirección no queda huérfana.
const UNDER_LIMIT = `(SELECT COUNT(*) FROM client_addresses WHERE client_id = ?) < ${MAX_SAVED_ADDRESSES}`;
const DEMOTE_FOR_INSERT_SQL = `UPDATE client_addresses SET is_default = 0 WHERE client_id = ? AND is_default = 1 AND ${UNDER_LIMIT}`;
const INSERT_SQL = `INSERT INTO client_addresses (id, client_id, label, street, number, floor, between_streets, locality, notes, address, lat, lng, is_default)
  SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN EXISTS (SELECT 1 FROM client_addresses WHERE client_id = ? AND is_default = 1) THEN 0 ELSE 1 END
  WHERE ${UNDER_LIMIT} AND EXISTS (SELECT 1 FROM clients WHERE id = ? AND user_id = ?)`;

function requireCliente(actor: Actor): string {
  if (actor.kind !== "cliente") throw new ForbiddenError();
  return actor.userId;
}

async function rowsOf(db: SqlDatabase, clientId: string): Promise<Row[]> {
  const { results } = await db
    .prepare(`SELECT ${COLS} FROM client_addresses WHERE client_id = ? ORDER BY is_default DESC, created_at ASC, rowid ASC`)
    .bind(clientId)
    .all<Row>();
  return results.map((r) => ({ ...r }));
}

export async function listOwnAddresses(db: SqlDatabase, actor: Actor): Promise<SavedAddressView[]> {
  const clientId = await ownClientId(db, requireCliente(actor));
  return clientId ? (await rowsOf(db, clientId)).map(viewOf) : [];
}

export async function getOwnAddress(db: SqlDatabase, actor: Actor, id: string): Promise<SavedAddressView | null> {
  const clientId = await ownClientId(db, requireCliente(actor));
  if (!clientId) return null;
  const row = await db.prepare(`SELECT ${COLS} FROM client_addresses WHERE id = ? AND client_id = ?`).bind(id, clientId).first<Row>();
  return row ? viewOf({ ...row }) : null;
}

export type CreateAddressResult =
  | { ok: true; address: SavedAddressView; created: boolean }
  | { ok: false; reason: "limit" | "no_client" };

export interface NewAddress {
  label?: string;
  form: AddressForm;
  lat: number;
  lng: number;
  makeDefault?: boolean;
}

const mirror = (db: SqlDatabase, clientId: string): SqlStatement => db.prepare(MIRROR_SQL).bind(clientId);
const promote = (db: SqlDatabase, clientId: string): SqlStatement => db.prepare(PROMOTE_SQL).bind(clientId, clientId);

/**
 * Agrega una dirección. El tope de 5 lo impone el propio INSERT (conteo dentro de la sentencia): dos pedidos simultáneos no lo superan.
 * Una igual a otra ya guardada no se duplica: devuelve la existente (`created: false`).
 */
export async function createOwnAddress(db: SqlDatabase, actor: Actor, input: NewAddress): Promise<CreateAddressResult> {
  const clientId = await ownClientId(db, requireCliente(actor));
  if (!clientId) return { ok: false, reason: "no_client" };
  const form = normalizeAddressForm(input.form);
  const key = addressKey(form);
  const existing = (await rowsOf(db, clientId)).find((r) => addressKey(formOf(r)) === key);
  if (existing) {
    if (input.makeDefault && Number(existing.is_default) !== 1) {
      const moved = await updateOwnAddress(db, actor, existing.id, { makeDefault: true });
      if (moved.ok) return { ok: true, address: moved.address, created: false };
    }
    return { ok: true, address: viewOf(existing), created: false };
  }

  const id = randomUUID();
  const statements: SqlStatement[] = [];
  if (input.makeDefault) {
    statements.push(db.prepare(DEMOTE_FOR_INSERT_SQL).bind(clientId, clientId));
  }
  statements.push(
    db
      .prepare(INSERT_SQL)
      .bind(id, clientId, labelOrDefault(input.label), form.street, form.number, form.floor, form.between, form.locality, form.notes, formatAddressText(form), input.lat, input.lng, clientId, clientId, clientId, requireCliente(actor)),
  );
  const insertAt = statements.length - 1;
  statements.push(mirror(db, clientId));
  const out = await db.batch(statements);
  if (out[insertAt].meta.changes === 0) return { ok: false, reason: "limit" };
  const created = await getOwnAddress(db, actor, id);
  return created ? { ok: true, address: created, created: true } : { ok: false, reason: "limit" };
}

export type UpdateAddressResult = { ok: true; address: SavedAddressView } | { ok: false; reason: "not_found" | "duplicate" };

export interface AddressPatch {
  label?: string;
  form?: AddressForm;
  lat?: number;
  lng?: number;
  makeDefault?: true;
}

/** Edita una dirección propia y/o la hace principal. Los pedidos ya hechos guardan su propio texto: no cambian. */
export async function updateOwnAddress(db: SqlDatabase, actor: Actor, id: string, patch: AddressPatch): Promise<UpdateAddressResult> {
  const clientId = await ownClientId(db, requireCliente(actor));
  if (!clientId) return { ok: false, reason: "not_found" };
  const rows = await rowsOf(db, clientId);
  const current = rows.find((r) => r.id === id);
  if (!current) return { ok: false, reason: "not_found" };

  const form = patch.form ? normalizeAddressForm(patch.form) : formOf(current);
  if (patch.form && rows.some((r) => r.id !== id && addressKey(formOf(r)) === addressKey(form))) return { ok: false, reason: "duplicate" };
  const label = patch.label !== undefined ? labelOrDefault(patch.label) : current.label;

  const statements: SqlStatement[] = [];
  if (patch.makeDefault) {
    statements.push(
      db
        .prepare("UPDATE client_addresses SET is_default = 0 WHERE client_id = ? AND is_default = 1 AND id <> ? AND EXISTS (SELECT 1 FROM client_addresses WHERE id = ? AND client_id = ?)")
        .bind(clientId, id, id, clientId),
    );
  }
  statements.push(
    db
      .prepare(
        `UPDATE client_addresses SET label = ?, street = ?, number = ?, floor = ?, between_streets = ?, locality = ?, notes = ?, address = ?, lat = ?, lng = ?,
           is_default = CASE WHEN ? = 1 THEN 1 ELSE is_default END, updated_at = ?
         WHERE id = ? AND client_id = ?`,
      )
      .bind(label, form.street, form.number, form.floor, form.between, form.locality, form.notes, formatAddressText(form), patch.lat ?? current.lat, patch.lng ?? current.lng, patch.makeDefault ? 1 : 0, nowIso(), id, clientId),
  );
  statements.push(promote(db, clientId), mirror(db, clientId));
  await db.batch(statements);
  const saved = await getOwnAddress(db, actor, id);
  return saved ? { ok: true, address: saved } : { ok: false, reason: "not_found" };
}

/** Borra una dirección propia; si era la principal, pasa a serlo la usada más recientemente (o la más nueva). Devuelve false si no es suya. */
export async function deleteOwnAddress(db: SqlDatabase, actor: Actor, id: string): Promise<boolean> {
  const clientId = await ownClientId(db, requireCliente(actor));
  // Sin este control, borrar un id inexistente vaciaría la dirección que el local cargó en la ficha (el espejo se reescribe).
  if (!clientId || !(await getOwnAddress(db, actor, id))) return false;
  const [removed] = await db.batch([
    db.prepare("DELETE FROM client_addresses WHERE id = ? AND client_id = ?").bind(id, clientId),
    promote(db, clientId),
    mirror(db, clientId),
  ]);
  return removed.meta.changes === 1;
}

/** Marca la dirección como usada en un pedido (decide cuál queda principal si se borra la principal). */
export async function markOwnAddressUsed(db: SqlDatabase, actor: Actor, id: string): Promise<void> {
  const clientId = await ownClientId(db, requireCliente(actor));
  if (!clientId) return;
  await db.prepare("UPDATE client_addresses SET last_used_at = ? WHERE id = ? AND client_id = ?").bind(nowIso(), id, clientId).run();
}
