ALTER TABLE products ADD COLUMN solo_retiro INTEGER NOT NULL DEFAULT 0 CHECK (solo_retiro IN (0,1));
UPDATE products SET solo_retiro = 1 WHERE fudo_id IN (24, 25, 26, 27, 28, 29, 30);
