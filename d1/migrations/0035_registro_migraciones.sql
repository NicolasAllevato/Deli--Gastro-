-- Registro de migraciones para `wrangler d1 migrations apply` (docs/MIGRACIONES_D1.md).
-- Hasta la 0033 las migraciones se aplicaron a mano con `execute --file`, sin tabla de control.
-- Este archivo crea la tabla que wrangler espera (mismo esquema que crea él) y anota las ya aplicadas.
--
-- IMPORTANTE: aplicar PRIMERO la 0034 (cron_runs) con execute --file; esta se aplica UNA SOLA VEZ y A MANO, ANTES del primer `migrations apply`:
--   npx wrangler d1 execute deli-gastro --remote --config wrangler.jsonc --file d1/migrations/0035_registro_migraciones.sql
-- Si se corriera `migrations apply` primero, wrangler intentaría re-aplicar 0002-0033 (varias no son idempotentes).
-- 0001 vive en d1/schema/0001_inicial.sql (no en este directorio) y se registra igual. Idempotente.
CREATE TABLE IF NOT EXISTS d1_migrations (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT UNIQUE,
  applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL
);

INSERT OR IGNORE INTO d1_migrations (name) VALUES
  ('0001_inicial.sql'),
  ('0002_unicos_idempotencia.sql'),
  ('0003_order_items_fudo_detalle.sql'),
  ('0004_user_phone.sql'),
  ('0005_user_legal_version.sql'),
  ('0006_live_versions.sql'),
  ('0007_fudo_ventas_escrituras.sql'),
  ('0008_integration_settings.sql'),
  ('0009_products_show_in_portal.sql'),
  ('0010_kb_negocio.sql'),
  ('0011_kb_aprendizaje.sql'),
  ('0012_bot_nonces_turnos.sql'),
  ('0013_kb_conversaciones_reales.sql'),
  ('0014_reclamos.sql'),
  ('0015_carta_estructurada.sql'),
  ('0016_reclamos_flujo.sql'),
  ('0017_reclamos_sugerencia.sql'),
  ('0018_user_staff_role_permissions.sql'),
  ('0019_eliminacion_datos.sql'),
  ('0020_user_delete_conserva_historial.sql'),
  ('0021_clients_unsubscribed.sql'),
  ('0022_kb_negocio_fts.sql'),
  ('0023_fudo_modificadores.sql'),
  ('0024_saldo_a_favor.sql'),
  ('0025_saldo_vencimiento.sql'),
  ('0026_sitio_web_links.sql'),
  ('0027_sitio_web_publicacion.sql'),
  ('0028_retiro_en_local.sql'),
  ('0029_sitio_categorias_orden.sql'),
  ('0030_sitio_promos.sql'),
  ('0031_sitio_productos.sql'),
  ('0032_show_in_site_y_sync_detalle.sql'),
  ('0033_reintento_geocodificacion.sql'),
  ('0034_cron_runs.sql'),
  ('0035_registro_migraciones.sql');
