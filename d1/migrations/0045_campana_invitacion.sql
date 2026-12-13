-- 0045: campaña «Invitar a crear su cuenta» (WhatsApp con plantilla a clientes de la base que no tienen cuenta en el portal).
-- Solo agrega: columnas nulas y tablas nuevas. Nada de lo que ya existe cambia de forma ni de significado.
-- Debe aplicarse antes que el código que la lee. NO aplicar en remoto sin OK del usuario.
--
-- Quién aceptó recibir novedades: clients.wa_marketing_opt_in ya existía; se suman la fecha y quién lo marcó (id del usuario admin).
-- Quién pidió BAJA: ya se distingue con clients.unsubscribed_at (0021; lo escriben el Worker y la baja de cuenta), por eso no hay otra marca.
ALTER TABLE clients ADD COLUMN wa_opt_in_at TEXT;
ALTER TABLE clients ADD COLUMN wa_opt_in_by TEXT;

-- kind: NULL o 'promo' = campaña de promoción de siempre; 'invite' = invitación a crear la cuenta.
-- stopped_at: el local frenó el envío (o se frenó solo por un error de Meta); NULL = puede seguir. stop_reason: motivo corto.
-- El CHECK de status (sending/done/failed) no se toca: una campaña frenada sigue en 'sending' con stopped_at.
ALTER TABLE wa_campaigns ADD COLUMN kind TEXT CHECK (kind IS NULL OR kind IN ('promo','invite'));
ALTER TABLE wa_campaigns ADD COLUMN stopped_at TEXT;
ALTER TABLE wa_campaigns ADD COLUMN stop_reason TEXT CHECK (stop_reason IS NULL OR length(stop_reason) <= 40);

-- Lista congelada de una campaña de invitación: un renglón por teléfono. Se avanza en tandas y cada renglón se reclama con un
-- UPDATE condicional (pending → sending) antes de mandar, así dos pestañas o un reintento nunca envían dos veces.
-- 'sending' que no pasa a 'sent' ni 'failed' es un envío sin confirmar: no se reenvía solo.
-- error_code: código corto de Meta o motivo de salteo; nunca texto libre ni datos de la persona.
CREATE TABLE IF NOT EXISTS wa_campaign_recipients (
  campaign_id  TEXT NOT NULL REFERENCES wa_campaigns(id) ON DELETE CASCADE,
  client_id    TEXT REFERENCES clients(id) ON DELETE SET NULL,
  phone_digits TEXT NOT NULL CHECK (length(phone_digits) = 10),
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed','skipped')),
  wamid        TEXT,
  error_code   TEXT CHECK (error_code IS NULL OR length(error_code) <= 40),
  claimed_at   TEXT,
  sent_at      TEXT,
  PRIMARY KEY (campaign_id, phone_digits)
);
CREATE INDEX IF NOT EXISTS wa_campaign_recipients_status_idx ON wa_campaign_recipients (campaign_id, status);
CREATE INDEX IF NOT EXISTS wa_campaign_recipients_client_idx ON wa_campaign_recipients (client_id);

-- Una sola invitación por teléfono entre TODAS las campañas, garantizada por la base: la fila se reserva ANTES de llamar a Meta.
-- Se libera solo cuando Meta confirmó que el mensaje no salió (límite de tasa o error de cuenta/plantilla/token).
-- Sin ON DELETE CASCADE a propósito: borrar una campaña no puede devolverle la invitación a nadie.
CREATE TABLE IF NOT EXISTS wa_invites (
  phone_digits TEXT PRIMARY KEY CHECK (length(phone_digits) = 10),
  campaign_id  TEXT NOT NULL REFERENCES wa_campaigns(id),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS wa_invites_campaign_idx ON wa_invites (campaign_id);
