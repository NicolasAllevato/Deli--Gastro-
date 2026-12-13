-- 0044: confianza del punto de una dirección (¿lo encontró el mapa con una coincidencia única o lo eligió el cliente entre candidatos?).
-- Solo agrega columnas nulas. NULL = no se sabe (pedidos y direcciones anteriores, bot, Fudo): no muestra ningún aviso.
-- `verified` = 0 → «Ubicación sin confirmar» para el local; `map_label` es el lugar que encontró el mapa (hasta 200 caracteres).
-- El código escribe estas columnas solo cuando la ubicación quedó sin confirmar y las lee con respaldo si faltan, pero igual se aplica
-- antes que el código. NO aplicar en remoto sin OK del usuario.
ALTER TABLE client_addresses ADD COLUMN verified INTEGER CHECK (verified IS NULL OR verified IN (0,1));
ALTER TABLE client_addresses ADD COLUMN map_label TEXT CHECK (map_label IS NULL OR length(map_label) <= 200);

ALTER TABLE orders ADD COLUMN address_verified INTEGER CHECK (address_verified IS NULL OR address_verified IN (0,1));
ALTER TABLE orders ADD COLUMN address_map_label TEXT CHECK (address_map_label IS NULL OR length(address_map_label) <= 200);
