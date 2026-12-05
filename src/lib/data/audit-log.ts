/**
 * Log de auditoría (tabla `audit_log`, migración 0037). Es "mejor esfuerzo": si falla (p. ej. la tabla
 * todavía no existe) se loguea el error y se sigue; nunca rompe la acción auditada.
 */
import { requireStaff, type Actor } from "./actor.ts";
import type { SqlDatabase } from "./sql.ts";

export interface AuditEntry {
  actorId: string | null;
  actorEmail: string | null;
  action: string;
  detail?: unknown;
}

const DETAIL_MAX = 1000;

/** Serializa el detalle entero; si pasa el tope guarda {"truncado":true} en vez de cortar el JSON a la mitad. */
function serializeDetail(detail: unknown): string | null {
  if (detail === undefined) return null;
  const json = JSON.stringify(detail);
  return json.length > DETAIL_MAX ? '{"truncado":true}' : json;
}

/** Registra una entrada. Devuelve true si se guardó. Solo personal del admin. */
export async function recordAudit(db: SqlDatabase, actor: Actor, entry: AuditEntry): Promise<boolean> {
  try {
    requireStaff(actor);
    await db
      .prepare("INSERT INTO audit_log (id, actor_id, actor_email, action, detail) VALUES (?, ?, ?, ?, ?)")
      .bind(
        crypto.randomUUID(),
        entry.actorId,
        entry.actorEmail,
        entry.action.slice(0, 80),
        serializeDetail(entry.detail),
      )
      .run();
    return true;
  } catch (e) {
    console.error("[audit-log]", entry.action, e instanceof Error ? e.message : String(e));
    return false;
  }
}
