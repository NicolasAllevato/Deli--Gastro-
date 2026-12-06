-- Confirmación de cuenta por mail: desde ahora quien tenga emailVerified=0 no puede ingresar con
-- email y contraseña hasta confirmar. Para no bloquear a nadie, todos los usuarios que ya existen
-- (clientes, personal, repartidores) quedan marcados como verificados. Solo D1.
-- Debe aplicarse antes que el código que exige la confirmación.
UPDATE "user" SET emailVerified = 1 WHERE emailVerified = 0;
