-- 0054: quién escribió cada mensaje saliente de WhatsApp (bot, local o sistema = plantillas automáticas).
-- Aditiva: NULL = mensaje entrante o anterior a la migración. Aplicar antes que el código. NO aplicar en remoto sin OK del usuario.
-- Rollback (con el código anterior ya publicado): ALTER TABLE wa_messages DROP COLUMN sender;
ALTER TABLE wa_messages ADD COLUMN sender TEXT CHECK (sender IS NULL OR sender IN ('bot','local','sistema'));
