-- 0051: plantillas de WhatsApp propias del local (armadas desde texto libre, creadas en Meta y usables en Campañas).
-- Solo agrega: una tabla nueva y una columna nula. Nada de lo que ya existe cambia de forma ni de significado.
-- Debe aplicarse antes que el código que la lee. NO aplicar en remoto sin OK del usuario.
--
-- La única variable de una plantilla propia es {{1}} (el nombre del cliente); el resto del texto es fijo.
-- name: el nombre que se registra en Meta (snake_case, único). example_name: el valor de ejemplo de {{1}} que Meta pide al aprobarla.
CREATE TABLE IF NOT EXISTS wa_templates (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 60),
  label        TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 60),
  category     TEXT NOT NULL CHECK (category IN ('UTILITY','MARKETING')),
  language     TEXT NOT NULL DEFAULT 'es_AR',
  body         TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 1024),
  footer       TEXT CHECK (footer IS NULL OR length(footer) <= 60),
  example_name TEXT NOT NULL,
  purpose      TEXT,
  created_by   TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- template_name: la plantilla propia con que se manda la campaña. NULL = la de siempre según el tipo (promoción o invitación).
ALTER TABLE wa_campaigns ADD COLUMN template_name TEXT;
