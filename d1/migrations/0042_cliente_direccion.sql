-- Dirección del cliente en campos separados (checkout del portal). `clients.address` sigue siendo el texto armado
-- («Calle Altura, Piso, Localidad») que leen el bot, el perfil y el admin; las columnas nuevas guardan las partes y
-- la coordenada para no volver a buscarla en cada pedido. Todas nulas. Solo D1.
-- Debe aplicarse antes que el código que las lee (el portal las pide en el SELECT de la ficha del cliente).
ALTER TABLE clients ADD COLUMN address_street TEXT;
ALTER TABLE clients ADD COLUMN address_number TEXT;
ALTER TABLE clients ADD COLUMN address_floor TEXT;
ALTER TABLE clients ADD COLUMN address_between TEXT;
ALTER TABLE clients ADD COLUMN address_locality TEXT;
ALTER TABLE clients ADD COLUMN address_notes TEXT;
ALTER TABLE clients ADD COLUMN address_lat REAL;
ALTER TABLE clients ADD COLUMN address_lng REAL;
