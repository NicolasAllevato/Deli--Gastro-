-- Vista previa de d1/manual/2026-12-limpieza.sql. SOLO SELECT: ids y conteos, sin nombres ni teléfonos.
-- Correr con: npx wrangler d1 execute deli-gastro --remote --config wrangler.jsonc --command "<una consulta>"

-- A) Ítems que se re-vinculan (esperado: 10).
SELECT count(*) AS items_a_relinkear
  FROM order_items
 WHERE product_id IS NULL AND fudo_product_id IS NOT NULL
   AND fudo_product_id IN (SELECT fudo_id FROM products WHERE fudo_id IS NOT NULL);

-- B) Clientes de prueba que se borran (ids y cuántos pedidos tiene cada uno; esperado: 5 clientes).
SELECT c.id, c.source,
       (SELECT count(*) FROM orders o WHERE o.client_id = c.id) AS pedidos,
       (SELECT count(*) FROM order_items i WHERE i.order_id IN (SELECT id FROM orders WHERE client_id = c.id)) AS items,
       (SELECT count(*) FROM order_events e WHERE e.order_id IN (SELECT id FROM orders WHERE client_id = c.id)) AS eventos
  FROM clients c
 WHERE c.name LIKE 'PRUEBA · %' AND c.source = 'app';

-- C) Control de seguridad: ningún cliente source='fudo' coincide con el patrón (esperado: 0).
SELECT count(*) AS fudo_con_nombre_prueba FROM clients WHERE name LIKE 'PRUEBA · %' AND source = 'fudo';

-- D) Pedido huérfano que se cancela (esperado: 1 fila, channel web, sin cliente).
SELECT id, channel, status, created_at, client_id IS NULL AS sin_cliente
  FROM orders WHERE id = '7f8a3723-0b54-43ca-9ac2-b882adb79247';

-- E) _migracion que se elimina (tabla y filas; respaldarla antes).
SELECT count(*) AS filas_en__migracion FROM _migracion;

-- F) Índice que se elimina (esperado: 1 fila).
SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'products_fudo_id_idx';
