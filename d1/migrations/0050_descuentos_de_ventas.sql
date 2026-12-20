-- 0050: descuento de las ventas de Fudo (el total del pedido ya viene con el descuento aplicado).
-- Solo agrega dos columnas con valor por defecto: nada de lo que ya existe cambia de forma ni de significado.
-- Debe aplicarse antes que el Worker y la app que la leen. NO aplicar en remoto sin OK del usuario.
ALTER TABLE orders ADD COLUMN discount_cents INTEGER NOT NULL DEFAULT 0 CHECK (discount_cents >= 0);
ALTER TABLE orders ADD COLUMN discount_label TEXT CHECK (discount_label IS NULL OR length(discount_label) <= 80);
