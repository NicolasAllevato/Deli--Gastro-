-- Promociones del sitio web editables desde la app (la app es la dueña una vez importadas con «Traer del sitio»).
--
--   id              id propio de la app (uuid).
--   site_id         id de la promo en el sitio; NULL = promo nueva que todavía no se creó allá (se da de alta al publicar).
--   items           JSON: [{product_id, quantity, variant_id, choice_group, notes}] (qué incluye la promo).
--   start_at/end_at vigencia en ISO UTC (NULL = sin límite).
--   price           pesos enteros; solo se publica si la promo NO está vinculada a un producto de la app (si lo está,
--                   precio, estado y foto salen del producto: ver site_links, kind = 'promotion').
--   image_url       foto en NUESTRO bucket. image_site_url = URL del sitio que le corresponde (evita volver a subirla).
--   creating_at     reclamo del alta (POST) para que dos corridas simultáneas no creen la promo dos veces.
CREATE TABLE IF NOT EXISTS site_promotions (
  id             TEXT PRIMARY KEY,
  site_id        TEXT UNIQUE,
  name           TEXT NOT NULL,
  description    TEXT NOT NULL DEFAULT '',
  items          TEXT NOT NULL DEFAULT '[]',
  start_at       TEXT,
  end_at         TEXT,
  terms          TEXT NOT NULL DEFAULT '',
  image_url      TEXT NOT NULL DEFAULT '',
  image_site_url TEXT NOT NULL DEFAULT '',
  price          INTEGER,
  channel        TEXT,
  active         INTEGER NOT NULL DEFAULT 1,
  sort_order     INTEGER,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  pushed_at      TEXT,
  last_error     TEXT,
  creating_at    TEXT
);
