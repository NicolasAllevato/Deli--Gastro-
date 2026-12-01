-- Limpieza manual de D1 (diciembre 2026). NO SE APLICA SOLA: el dueño aprueba primero la vista previa
-- (d1/manual/2026-12-limpieza-preview.sql) y recién ahí se corre, a mano:
--
--   0) Respaldo previo (tabla _migracion y las filas que se van a borrar):
--      npx wrangler d1 export deli-gastro --remote --config wrangler.jsonc --table _migracion --output respaldo-_migracion.sql
--      npx wrangler d1 export deli-gastro --remote --config wrangler.jsonc --output respaldo-completo-2026-12.sql
--   1) npx wrangler d1 execute deli-gastro --remote --config wrangler.jsonc --file d1/manual/2026-12-limpieza.sql
--
-- Cada bloque es independiente e idempotente (volver a correrlo no rompe ni borra de más).
-- Nunca toca clientes ni pedidos con source/channel 'fudo'.

-- 1) Índice redundante: products_fudo_id_uidx (UNIQUE) ya cubre las búsquedas por fudo_id.
DROP INDEX IF EXISTS products_fudo_id_idx;

-- 2) Re-vincular ítems de pedidos al producto de la app por el id de Fudo (son los que quedaron sin product_id
--    aunque el producto existe hoy). Solo completa NULLs; nunca pisa un vínculo existente.
UPDATE order_items
   SET product_id = (SELECT p.id FROM products p WHERE p.fudo_id = order_items.fudo_product_id)
 WHERE product_id IS NULL
   AND fudo_product_id IS NOT NULL
   AND fudo_product_id IN (SELECT fudo_id FROM products WHERE fudo_id IS NOT NULL);

-- 3) Datos de prueba: SOLO clientes cuyo nombre empieza con 'PRUEBA · ' y source = 'app' (nunca 'fudo'),
--    con sus pedidos, ítems y eventos. El resto de lo que cuelga del cliente (reseñas, puntos, saldo a favor)
--    se va por ON DELETE CASCADE; las conversaciones de WhatsApp quedan con client_id NULL.
DELETE FROM order_events
 WHERE order_id IN (SELECT o.id FROM orders o JOIN clients c ON c.id = o.client_id
                     WHERE c.name LIKE 'PRUEBA · %' AND c.source = 'app');
DELETE FROM order_items
 WHERE order_id IN (SELECT o.id FROM orders o JOIN clients c ON c.id = o.client_id
                     WHERE c.name LIKE 'PRUEBA · %' AND c.source = 'app');
DELETE FROM orders
 WHERE client_id IN (SELECT id FROM clients WHERE name LIKE 'PRUEBA · %' AND source = 'app');
DELETE FROM clients
 WHERE name LIKE 'PRUEBA · %' AND source = 'app';

-- 4) Pedido web huérfano abierto desde 2026-06-13 (sin cliente, "En Camino" desde hace meses): se cancela.
UPDATE orders
   SET status = 'Cancelado', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
 WHERE id = '7f8a3723-0b54-43ca-9ac2-b882adb79247'
   AND channel = 'web'
   AND client_id IS NULL
   AND status NOT IN ('Finalizados', 'Cancelado');

-- 5) _migracion: tabla auxiliar de la copia Supabase -> D1 (2026-11-15). Se borra DESPUÉS de exportarla (paso 0).
DROP TABLE IF EXISTS _migracion;
