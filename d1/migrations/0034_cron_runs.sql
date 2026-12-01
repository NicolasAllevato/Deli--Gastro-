-- Registro de corridas de los crons (encuestas-cron, finanzas-sync). NO aplicar en remoto sin OK del dueño.
-- Tabla genérica y no fudo_sync_runs: esa tiene columnas de catálogo (categorías/productos), un CHECK sobre `kind`
-- (cambiarlo en SQLite exige reconstruir la tabla) y la leen el mapeo y el tablero de Fudo; los crons ajenos a Fudo
-- no tienen por qué mezclarse ahí.
--   worker     Worker que corrió ('encuestas-cron', 'finanzas-sync').
--   job        tarea dentro del Worker ('encuestas', 'resumen-diario', 'sitio-publish', 'reporte-diario', 'purga').
--   processed  cuántas cosas procesó (encuestas enviadas, filas de reporte, filas purgadas); NULL si no aplica.
--   detail     JSON corto (respuesta de la app, status HTTP, conteos por paso), recortado a 1000 caracteres.
--   error      mensaje del fallo (ok = 0). Una falla queda visible en /admin/fudo.
-- La purga diaria (finanzas-sync) borra ok > 30 días y todo > 90 días.
CREATE TABLE IF NOT EXISTS cron_runs (
  id        TEXT PRIMARY KEY,
  worker    TEXT NOT NULL,
  job       TEXT NOT NULL,
  ran_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ok        INTEGER NOT NULL CHECK (ok IN (0, 1)),
  processed INTEGER,
  detail    TEXT,
  error     TEXT
);
CREATE INDEX IF NOT EXISTS cron_runs_job_ran_idx ON cron_runs (job, ran_at DESC);
CREATE INDEX IF NOT EXISTS cron_runs_ran_idx ON cron_runs (ran_at);
