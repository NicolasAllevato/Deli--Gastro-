-- 0043: «Mis direcciones» del portal (hasta 5 por cliente) y forma de pago preferida.
-- Solo agrega. `clients.address` y `clients.address_*` siguen siendo el ESPEJO de la dirección principal: lo leen el bot de
-- WhatsApp, el admin, Fudo y los informes, y lo mantiene el servidor en el mismo lote que cada cambio de direcciones.
-- Relleno: la dirección que ya guardó el portal (0042, con coordenada) pasa a ser la principal «Principal».
-- Debe aplicarse antes que el código que la lee. NO aplicar en remoto sin OK del usuario.
CREATE TABLE IF NOT EXISTS client_addresses (
  id              TEXT PRIMARY KEY,
  client_id       TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  label           TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 30),
  street          TEXT NOT NULL CHECK (length(street) BETWEEN 1 AND 80),
  number          TEXT NOT NULL CHECK (length(number) BETWEEN 1 AND 10),
  floor           TEXT NOT NULL DEFAULT '' CHECK (length(floor) <= 30),
  between_streets TEXT NOT NULL DEFAULT '' CHECK (length(between_streets) <= 80),
  locality        TEXT NOT NULL CHECK (length(locality) BETWEEN 1 AND 60),
  notes           TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 120),
  address         TEXT NOT NULL,
  lat             REAL NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng             REAL NOT NULL CHECK (lng BETWEEN -180 AND 180),
  is_default      INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0,1)),
  last_used_at    TEXT,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS client_addresses_client_idx ON client_addresses (client_id);
-- Una sola principal por cliente, garantizada por la base.
CREATE UNIQUE INDEX IF NOT EXISTS client_addresses_one_default ON client_addresses (client_id) WHERE is_default = 1;

INSERT INTO client_addresses (id, client_id, label, street, number, floor, between_streets, locality, notes, address, lat, lng, is_default)
-- UUID v4: las rutas validan ese formato.
SELECT lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))), id, 'Principal', address_street, address_number, COALESCE(address_floor, ''), COALESCE(address_between, ''),
       address_locality, COALESCE(address_notes, ''), COALESCE(NULLIF(address, ''), address_street || ' ' || address_number), address_lat, address_lng, 1
FROM clients
-- Solo fichas con cuenta: la de una cuenta dada de baja no se copia a una tabla que su titular ya no puede ver ni borrar.
WHERE user_id IS NOT NULL AND source = 'app' AND address_lat BETWEEN -90 AND 90 AND address_lng BETWEEN -180 AND 180
  AND length(COALESCE(address_street, '')) BETWEEN 1 AND 80
  AND length(COALESCE(address_number, '')) BETWEEN 1 AND 10
  AND length(COALESCE(address_locality, '')) BETWEEN 1 AND 60
  AND length(COALESCE(address_floor, '')) <= 30 AND length(COALESCE(address_between, '')) <= 80 AND length(COALESCE(address_notes, '')) <= 120
  AND NOT EXISTS (SELECT 1 FROM client_addresses a WHERE a.client_id = clients.id);

-- Medio de pago que el carrito trae elegido (no guarda datos de tarjetas). NULL = sin preferencia.
ALTER TABLE clients ADD COLUMN preferred_payment TEXT CHECK (preferred_payment IS NULL OR preferred_payment IN ('Mercado Pago','Efectivo'));
