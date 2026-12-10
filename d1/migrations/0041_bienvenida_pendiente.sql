-- Personal creado sin contraseña (mail de bienvenida): 1 hasta que la persona elige la suya.
-- Solo mientras vale 1 se emiten links de bienvenida de 72 h. Solo D1. Debe aplicarse antes que el código que lo usa.
ALTER TABLE "user" ADD COLUMN welcome_pending INTEGER NOT NULL DEFAULT 0;
