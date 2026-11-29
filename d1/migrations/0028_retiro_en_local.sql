-- Retiro en el local: modalidad del pedido. Los pedidos existentes (y todos los que no digan nada) son envíos.
-- Un pedido 'pickup' no lleva dirección ni coordenadas de entrega, no paga envío y nunca va a un repartidor.
-- Solo D1 (como credit_applied_cents): el espejo con Supabase no copia esta columna.
ALTER TABLE orders ADD COLUMN fulfillment TEXT NOT NULL DEFAULT 'delivery' CHECK (fulfillment IN ('delivery', 'pickup'));
