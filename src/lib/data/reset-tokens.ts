import type { SqlStatement, SqlDatabase } from "./sql.ts";

/** Anula los links de restablecer/bienvenida abiertos de un usuario (Better Auth los guarda como `reset-password:<token>` con el id en `value`). */
export function revokeResetTokensStatement(db: SqlDatabase, userId: string): SqlStatement {
  return db.prepare(`DELETE FROM "verification" WHERE identifier LIKE 'reset-password:%' AND value = ?`).bind(userId);
}
