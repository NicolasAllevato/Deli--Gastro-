-- 0053: opciones de cada promo definidas en el admin (Promos del día -> «Qué elige el cliente»).
-- Un grupo = «elegir N de estos productos» dentro de una promo; los productos son siempre de Fudo (products.fudo_id o
-- fudo_modifier_options.product_fudo_id), nunca texto libre: el nombre se toma de Fudo al leer.
-- Si una promo tiene grupos acá, REEMPLAZAN a los de Fudo (fudo_product_groups); si no, rige lo de Fudo.
-- Los ids los asigna la app (enteros < 1.000.000.000, sin AUTOINCREMENT) y se publican al carrito, al bot y a la API como
-- 1.000.000.000 + id, para que nunca choquen con los option_id / group_fudo_id de Fudo.
-- Orden de publicación: esta migración -> fudo-gateway -> app -> whatsapp-bot; los grupos se configuran en el admin después.
-- Solo agrega tablas: nada de lo que ya existe cambia. NO aplicar en remoto sin OK del usuario.
CREATE TABLE IF NOT EXISTS promo_option_groups (
  id              INTEGER PRIMARY KEY CHECK (id > 0 AND id < 1000000000),
  product_fudo_id INTEGER NOT NULL,
  name            TEXT NOT NULL CHECK (length(trim(name)) > 0),
  quantity        INTEGER NOT NULL CHECK (quantity >= 1 AND quantity <= 30),
  position        INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS promo_option_groups_product_idx ON promo_option_groups (product_fudo_id, position);

CREATE TABLE IF NOT EXISTS promo_option_items (
  id              INTEGER PRIMARY KEY CHECK (id > 0 AND id < 1000000000),
  group_id        INTEGER NOT NULL REFERENCES promo_option_groups (id) ON DELETE CASCADE,
  product_fudo_id INTEGER NOT NULL,
  position        INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (group_id, product_fudo_id)
);
CREATE INDEX IF NOT EXISTS promo_option_items_group_idx ON promo_option_items (group_id, position);
CREATE INDEX IF NOT EXISTS promo_option_items_product_idx ON promo_option_items (product_fudo_id);
