-- 0052: venta de la API pública de Fudo que corresponde a un pedido de la app enviado por POST /orders.
-- Las dos APIs no comparten id: el importador cruza por total, teléfono y hora y guarda acá la venta, para no importarla de nuevo.
-- NO reutiliza fudo_sale_id: esa columna maneja pagos, cierre y anulación en Fudo (src/lib/data/fudo-sales.ts).
-- Solo agrega una columna nula y un índice: nada de lo que ya existe cambia. NO aplicar en remoto sin OK del usuario.
ALTER TABLE orders ADD COLUMN fudo_linked_sale_id INTEGER;
CREATE UNIQUE INDEX IF NOT EXISTS orders_fudo_linked_sale_id_uidx ON orders (fudo_linked_sale_id) WHERE fudo_linked_sale_id IS NOT NULL;
