-- 0046: cuenta única: número de cliente propio y vinculación VERIFICADA del WhatsApp con la cuenta del portal.
-- Solo agrega: columnas nulas, tablas nuevas, índices y triggers. Lo que ya existe no cambia de forma ni de significado,
-- salvo el trigger user_before_delete_keep_client (0020), que además limpia la verificación del teléfono.
-- Debe aplicarse antes que el código que lo usa (el código sigue andando sin ella: ver client-link-compat). NO aplicar en remoto sin OK del usuario.
--
-- (a) Número de cliente: clients.client_number. Se asigna a todas las fichas no anónimas, por orden de alta (created_at, id).
--     Las nuevas lo reciben por trigger. NUNCA se reutiliza ni cambia: el último número entregado vive en client_number_counter
--     (una sola fila), así que borrar la ficha con el número más alto no libera su número.
--     Atomicidad: el trigger se dispara por cada fila insertada (también en INSERT multi-fila y en el INSERT ... ON CONFLICT DO UPDATE de
--     la sincronización de Fudo: solo cuando de verdad se inserta) y D1/SQLite serializa las escrituras; el contador y la ficha se
--     actualizan en la misma transacción que el INSERT. El índice único es la última defensa.
--     Fichas anónimas (mostrador, apps de delivery): sin número. Si una pasa a ser real (is_anonymous 1 → 0) recibe uno.
ALTER TABLE clients ADD COLUMN client_number INTEGER;

-- El trigger clients_updated_at pisaría updated_at de todas las fichas con este backfill: se suelta y se recrea igual (d1/schema/0001_inicial.sql).
DROP TRIGGER IF EXISTS clients_updated_at;
WITH numbered AS (
  SELECT id, row_number() OVER (ORDER BY created_at, id) AS n FROM clients WHERE is_anonymous = 0
)
UPDATE clients SET client_number = numbered.n FROM numbered WHERE clients.id = numbered.id;
CREATE TRIGGER clients_updated_at AFTER UPDATE ON clients
  WHEN NEW.updated_at = OLD.updated_at
  BEGIN UPDATE clients SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = NEW.id; END;

CREATE TABLE IF NOT EXISTS client_number_counter (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  last_number INTEGER NOT NULL CHECK (last_number >= 0)
);
INSERT INTO client_number_counter (id, last_number) VALUES (1, COALESCE((SELECT MAX(client_number) FROM clients), 0));

CREATE UNIQUE INDEX IF NOT EXISTS clients_client_number_uidx ON clients (client_number) WHERE client_number IS NOT NULL;

CREATE TRIGGER IF NOT EXISTS clients_assign_number AFTER INSERT ON clients
WHEN NEW.client_number IS NULL AND NEW.is_anonymous = 0
BEGIN
  UPDATE client_number_counter SET last_number = last_number + 1 WHERE id = 1;
  UPDATE clients SET client_number = (SELECT last_number FROM client_number_counter WHERE id = 1) WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS clients_assign_number_on_real AFTER UPDATE OF is_anonymous ON clients
WHEN OLD.is_anonymous = 1 AND NEW.is_anonymous = 0 AND NEW.client_number IS NULL
BEGIN
  UPDATE client_number_counter SET last_number = last_number + 1 WHERE id = 1;
  UPDATE clients SET client_number = (SELECT last_number FROM client_number_counter WHERE id = 1) WHERE id = NEW.id;
END;

-- (b) Teléfono verificado: lo escribe SOLO la unión de fichas (src/lib/data/client-link.ts) tras probar que el dueño de la cuenta
--     controla ese WhatsApp. Un teléfono verificado pertenece a una sola ficha (índice único parcial).
ALTER TABLE clients ADD COLUMN phone_verified_at TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS clients_phone_verified_uidx ON clients (phone_digits) WHERE phone_verified_at IS NOT NULL;

-- (c) Códigos de vinculación. El código en claro NUNCA se guarda: solo code_hash (HMAC-SHA256).
--     conversation_id / asked_at: la conversación de WhatsApp que lo mandó y cuándo se le preguntó «¿es tu cuenta?».
--     confirmed_at: el cliente respondió VINCULAR por WhatsApp; la unión recién se ejecuta cuando la cuenta la confirma en el portal (30 min).
--     used_at: se resolvió (outcome 'linked' o 'rejected'); un código se usa una sola vez.
CREATE TABLE IF NOT EXISTS client_link_codes (
  id              TEXT PRIMARY KEY,
  client_id       TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  code_hash       TEXT NOT NULL UNIQUE,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at      TEXT NOT NULL,
  conversation_id TEXT REFERENCES wa_conversations(id) ON DELETE SET NULL,
  asked_at        TEXT,
  confirmed_at    TEXT,
  used_at         TEXT,
  outcome         TEXT CHECK (outcome IS NULL OR outcome IN ('linked','rejected'))
);
CREATE INDEX IF NOT EXISTS client_link_codes_client_idx ON client_link_codes (client_id, created_at DESC);
CREATE INDEX IF NOT EXISTS client_link_codes_conversation_idx ON client_link_codes (conversation_id) WHERE conversation_id IS NOT NULL;

-- Intentos fallidos (código inexistente, vencido o ya usado) por conversación: tope por ventana.
CREATE TABLE IF NOT EXISTS client_link_attempts (
  conversation_id TEXT PRIMARY KEY REFERENCES wa_conversations(id) ON DELETE CASCADE,
  failures        INTEGER NOT NULL DEFAULT 0 CHECK (failures >= 0),
  window_start    TEXT NOT NULL
);

-- (d) account_closed_at: la ficha de una cuenta dada de baja (el trigger de abajo la marca). Ya no se encuentra por teléfono ni se une a otra cuenta.
ALTER TABLE clients ADD COLUMN account_closed_at TEXT;

-- (e) Dar de baja la cuenta (0020 desvincula la ficha, user_id = NULL): sin cuenta ya no hay nada que verifique el teléfono, así que se limpia
--     phone_verified_at (el teléfono queda libre para otra cuenta), se sueltan sus conversaciones de WhatsApp y se anulan los códigos de vinculación pendientes. La ficha, su número de
--     cliente, sus puntos y su historial se conservan, igual que antes.
DROP TRIGGER IF EXISTS user_before_delete_keep_client;
CREATE TRIGGER user_before_delete_keep_client
BEFORE DELETE ON "user"
BEGIN
  UPDATE client_link_codes SET used_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), outcome = 'rejected'
   WHERE used_at IS NULL AND client_id IN (SELECT id FROM clients WHERE user_id = OLD.id);
  UPDATE wa_conversations SET client_id = NULL WHERE client_id IN (SELECT id FROM clients WHERE user_id = OLD.id);
  UPDATE clients SET user_id = NULL, phone_verified_at = NULL, account_closed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE user_id = OLD.id;
END;
