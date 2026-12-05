-- Log de auditoría genérico (quién hizo qué). Primer uso: exportación de clientes. NO aplicar en remoto sin OK del dueño.
--   actor_id / actor_email  usuario que ejecutó la acción.
--   action                  identificador corto ('clients.export').
--   detail                  JSON corto (filas, formato, rango), recortado a 1000 caracteres.
CREATE TABLE IF NOT EXISTS audit_log (
  id          TEXT PRIMARY KEY,
  actor_id    TEXT,
  actor_email TEXT,
  action      TEXT NOT NULL,
  detail      TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS audit_log_action_created_idx ON audit_log (action, created_at DESC);
