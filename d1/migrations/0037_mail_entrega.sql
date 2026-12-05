-- Mail de resumen al cliente cuando el pedido queda ENTREGADO. La columna es la marca de "ya enviado":
-- el envío la toma con un UPDATE condicional (IS NULL) para no duplicar si se marca dos veces. Solo D1.
-- Sin aplicar: se aplica con `wrangler d1 migrations apply` (docs/MIGRACIONES_D1.md). Sin la columna el mail se omite.
ALTER TABLE orders ADD COLUMN delivery_email_sent_at TEXT;
