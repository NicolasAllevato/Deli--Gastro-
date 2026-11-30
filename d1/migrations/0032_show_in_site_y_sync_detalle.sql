-- Visibilidad por producto en el sitio web, separada del portal (show_in_portal, 0009).
-- show_in_site la maneja SOLO el admin: el sync de Fudo nunca la escribe. El sitio publica active = is_active AND show_in_site.
-- DEFAULT 1: lo que hoy se ve en el sitio sigue viéndose; el dueño decide por producto.
ALTER TABLE products ADD COLUMN show_in_site INTEGER NOT NULL DEFAULT 1 CHECK (show_in_site IN (0,1));

-- Bitácora del sync de catálogo: cuántas bajas frenó el guardarraíl y el detalle (qué productos cambiaron / se frenaron).
ALTER TABLE fudo_sync_runs ADD COLUMN blocked INTEGER NOT NULL DEFAULT 0;
ALTER TABLE fudo_sync_runs ADD COLUMN detail TEXT;
