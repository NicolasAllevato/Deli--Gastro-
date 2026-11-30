-- Carta del sitio web: categorías y orden de los productos, editables desde la app (Etapa 3 de la integración).
--
-- Dos tablas porque tienen distinto grano: una fila por categoría del sitio y una fila por producto del sitio
-- (solo guarda su lugar dentro de la categoría; precios, variantes y fotos NO se copian: siguen siendo del sitio/vínculos).
--
--   site_categories     site_id = id de la categoría en el sitio; las altas hechas en la app llevan 'new:<uuid>' hasta que
--                       se publican (entonces se reemplaza por el id real). visible = activa en el sitio (nunca se borra).
--                       sort_order solo vale por su orden relativo: el sitio recibe lo mínimo para quedar en ese orden.
--   site_product_order  site_product_id = id del producto en el sitio; name = nombre en el sitio (solo para mostrar).
--
-- Se llenan con «Traer del sitio». Con las dos tablas vacías no se publica nada.
CREATE TABLE IF NOT EXISTS site_categories (
  site_id    TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  subtitle   TEXT NOT NULL DEFAULT '',
  visible    INTEGER NOT NULL DEFAULT 1 CHECK (visible IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  pushed_at  TEXT
);

CREATE TABLE IF NOT EXISTS site_product_order (
  site_product_id  TEXT PRIMARY KEY,
  site_category_id TEXT NOT NULL,
  name             TEXT NOT NULL,
  sort_order       INTEGER NOT NULL DEFAULT 0,
  updated_at       TEXT NOT NULL,
  pushed_at        TEXT
);
CREATE INDEX IF NOT EXISTS site_product_order_cat_idx ON site_product_order (site_category_id, sort_order);
