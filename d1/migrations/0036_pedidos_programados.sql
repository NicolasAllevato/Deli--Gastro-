-- Pedidos programados: el cliente pide para una hora puntual («2 pizzas para las 21:30», «mañana a las 13»).
-- scheduled_for: ISO UTC de la hora pedida. NULL = pedido normal (lo antes posible). Solo D1.
-- Se aplica con `wrangler d1 migrations apply` (docs/MIGRACIONES_D1.md); wrangler la registra solo.
ALTER TABLE orders ADD COLUMN scheduled_for TEXT;
CREATE INDEX IF NOT EXISTS orders_scheduled_idx ON orders (scheduled_for) WHERE scheduled_for IS NOT NULL;
