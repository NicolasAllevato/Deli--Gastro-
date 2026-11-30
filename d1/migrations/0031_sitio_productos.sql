-- Productos de la carta del sitio web editables desde la app (nombre, descripción, variantes y precios por canal).
--
-- Una fila por producto del sitio. `variants` y `prices` son JSON con la lista COMPLETA del producto:
--   variants: [{ "id": "<id del sitio | new:x>", "label": "Entera" }]  (en el orden del sitio)
--   prices:   [{ "id": "<id del sitio | new:x>", "variantId": "<id | new:x | null>", "channel": "salon|delivery|ambos",
--                "amount": 25000 | null, "active": true }]            (amount null = «Consultar»)
-- Se llena con «Traer del sitio». Con la tabla vacía NO se publica nada. El PUT /products del sitio REEMPLAZA las listas,
-- por eso el publicador siempre manda la lista completa armada desde esta copia y nunca elimina sin confirmación.
--   dirty = 1: hay cambios guardados que todavía no están en el sitio (protege la fila de «Traer del sitio»).
CREATE TABLE IF NOT EXISTS site_products (
  site_id       TEXT PRIMARY KEY,
  category_id   TEXT NOT NULL,
  name          TEXT NOT NULL,
  description   TEXT NOT NULL DEFAULT '',
  review_status TEXT,
  review_note   TEXT,
  variants      TEXT NOT NULL DEFAULT '[]',
  prices        TEXT NOT NULL DEFAULT '[]',
  sort_order    INTEGER NOT NULL DEFAULT 0,
  dirty         INTEGER NOT NULL DEFAULT 0 CHECK (dirty IN (0, 1)),
  updated_at    TEXT NOT NULL,
  pushed_at     TEXT,
  last_error    TEXT
);
CREATE INDEX IF NOT EXISTS site_products_cat_idx ON site_products (category_id, sort_order);
