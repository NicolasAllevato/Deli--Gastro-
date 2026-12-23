/** Ejecuta el plan de «Qué elige el cliente» en D1: todas las sentencias en un solo `batch` (atómico). */
import type { SaveOp } from "../promo-options-plan.ts";
import type { SqlDatabase, SqlStatement } from "./sql.ts";

const CHUNK = 90;

function inChunks(db: SqlDatabase, sql: (placeholders: string) => string, ids: readonly number[]): SqlStatement[] {
  const out: SqlStatement[] = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    out.push(db.prepare(sql(chunk.map(() => "?").join(","))).bind(...chunk));
  }
  return out;
}

export function statementsFor(db: SqlDatabase, ops: readonly SaveOp[]): SqlStatement[] {
  return ops.flatMap((op): SqlStatement[] => {
    switch (op.kind) {
      case "deleteItemsOfGroups": return inChunks(db, (p) => `DELETE FROM promo_option_items WHERE group_id IN (${p})`, op.groupIds);
      case "deleteGroups": return inChunks(db, (p) => `DELETE FROM promo_option_groups WHERE id IN (${p})`, op.ids);
      case "deleteItems": return inChunks(db, (p) => `DELETE FROM promo_option_items WHERE id IN (${p})`, op.ids);
      case "insertGroup":
        return [db.prepare("INSERT INTO promo_option_groups (id, product_fudo_id, name, quantity, position) VALUES (?, ?, ?, ?, ?)").bind(op.id, op.productFudoId, op.name, op.quantity, op.position)];
      case "updateGroup":
        return [db.prepare("UPDATE promo_option_groups SET name = ?, quantity = ?, position = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").bind(op.name, op.quantity, op.position, op.id)];
      case "insertItem":
        return [db.prepare("INSERT INTO promo_option_items (id, group_id, product_fudo_id, position) VALUES (?, ?, ?, ?)").bind(op.id, op.groupId, op.productFudoId, op.position)];
      case "updateItem":
        return [db.prepare("UPDATE promo_option_items SET position = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").bind(op.position, op.id)];
    }
  });
}

/** Todo o nada: si una sentencia falla (p. ej. un id repetido por una carrera), la promo queda como estaba. */
export async function applyPromoSave(db: SqlDatabase, ops: readonly SaveOp[]): Promise<void> {
  const statements = statementsFor(db, ops);
  if (statements.length > 0) await db.batch(statements);
}
