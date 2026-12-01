-- Un reintento único de geocodificación: ahora se prueba Georef en CABA y en provincia de Buenos Aires y Nominatim,
-- así que los deliveries que se rindieron con 3 intentos pueden ubicarse. Si vuelven a fallar, el geocodificador
-- los deja otra vez en 3 y no se reintentan más. NO toca pedidos que ya tienen ubicación ni sin dirección.
UPDATE orders
   SET geocode_attempts = 0
 WHERE delivery_lat IS NULL
   AND delivery_address IS NOT NULL
   AND trim(delivery_address) <> ''
   AND geocode_attempts >= 3;
