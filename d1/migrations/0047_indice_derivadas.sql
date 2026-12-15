-- 0047: índice para las conversaciones derivadas a una persona (aviso del panel y campana de notificaciones).
-- Solo agrega un índice: nada de lo que ya existe cambia de forma ni de significado. El código anda igual sin él (solo más lento).
-- Debe aplicarse antes que el código que se beneficia de él. NO aplicar en remoto sin OK del usuario.
--
-- Las consultas filtran human_takeover = 1 y ordenan por updated_at descendente con un tope: con este índice leen solo
-- las filas derivadas, ya ordenadas, en vez de recorrer todas las conversaciones.
CREATE INDEX IF NOT EXISTS wa_conversations_takeover_idx ON wa_conversations (human_takeover, updated_at);
