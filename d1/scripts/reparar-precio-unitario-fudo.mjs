// Genera SQL (no lo ejecuta) para reparar el precio unitario de las líneas de ventas importadas de Fudo.
//
// Causa: antes del arreglo, `order_items.unit_price_cents` guardaba el `price` de Fudo, que en las líneas con
// cantidad > 1 es el subtotal de la línea. Un pedido es candidato cuando:
//   - channel = 'fudo' y tiene alguna línea con qty > 1 y precio > 0,
//   - la suma de los precios guardados coincide con el total del pedido (±1 %), o sea que cada línea guardó su subtotal,
//   - y qty * precio suma más que el total (+1 %): un pedido ya reparado deja de cumplirlo, así que se puede correr dos veces.
// Reparación: unit_price_cents = round(unit_price_cents / qty) en las líneas con qty > 1 de esos pedidos. Respaldo de
// los valores viejos en `order_items_precio_fudo_respaldo` (INSERT OR IGNORE: conserva el primero).
//
//   node d1/scripts/reparar-precio-unitario-fudo.mjs contar     -> SELECTs: cuántos pedidos/líneas toca y qué queda sin tocar
//   node d1/scripts/reparar-precio-unitario-fudo.mjs aplicar    -> respaldo + UPDATE (para wrangler d1 execute --file)
//
// No toca clientes, puntos ni pedidos de otro canal.

const TOLERANCIA_PCT = 1;

const PEDIDO_SUMAS = `SELECT o.id AS order_id, o.total_cents,
         SUM(i.qty * i.unit_price_cents) AS bruto,
         SUM(i.unit_price_cents) AS suma_unitarios,
         MAX(CASE WHEN i.qty > 1 AND i.unit_price_cents > 0 THEN 1 ELSE 0 END) AS hay_multiple
    FROM orders o JOIN order_items i ON i.order_id = o.id
   WHERE o.channel = 'fudo'
   GROUP BY o.id`;

/** Pedidos con el error "precio unitario = subtotal de la línea". */
export const PEDIDOS_CANDIDATOS = `SELECT order_id FROM (${PEDIDO_SUMAS})
 WHERE hay_multiple = 1 AND total_cents > 0
   AND ABS(suma_unitarios - total_cents) * 100 <= total_cents * ${TOLERANCIA_PCT}
   AND bruto * 100 > total_cents * ${100 + TOLERANCIA_PCT}`;

/** Pedidos de Fudo con líneas que suman 2 o más veces el total y que NO cumplen la condición exacta: solo listado. */
export const PEDIDOS_SIN_EXPLICAR = `SELECT order_id, total_cents, bruto, suma_unitarios FROM (${PEDIDO_SUMAS})
 WHERE total_cents >= 0 AND bruto >= 2 * total_cents
   AND order_id NOT IN (${PEDIDOS_CANDIDATOS})`;

const TABLA_RESPALDO = `CREATE TABLE IF NOT EXISTS order_items_precio_fudo_respaldo (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  qty INTEGER NOT NULL,
  unit_price_cents_anterior INTEGER NOT NULL
);`;

const LINEAS_A_REPARAR = `SELECT id FROM order_items WHERE qty > 1 AND unit_price_cents > 0 AND order_id IN (${PEDIDOS_CANDIDATOS})`;

export function sqlContar() {
  return `-- Solo lectura.
SELECT count(*) AS pedidos_a_reparar FROM (${PEDIDOS_CANDIDATOS});
SELECT count(*) AS lineas_a_reparar FROM (${LINEAS_A_REPARAR});
SELECT count(*) AS pedidos_con_lineas_2x_total_sin_explicar FROM (${PEDIDOS_SIN_EXPLICAR});
-- Los 2x_total_sin_explicar con total_cents mucho menor que bruto (ratio >= 1000) son el patrón B: solo se listan.
SELECT order_id, total_cents, bruto, suma_unitarios, bruto / MAX(total_cents, 1) AS ratio
  FROM (${PEDIDOS_SIN_EXPLICAR}) ORDER BY ratio DESC LIMIT 200;
`;
}

export function sqlAplicar() {
  return `${TABLA_RESPALDO}
INSERT OR IGNORE INTO order_items_precio_fudo_respaldo (id, order_id, qty, unit_price_cents_anterior)
  SELECT id, order_id, qty, unit_price_cents FROM order_items WHERE id IN (${LINEAS_A_REPARAR});
UPDATE order_items SET unit_price_cents = CAST(ROUND(unit_price_cents * 1.0 / qty) AS INTEGER)
 WHERE id IN (${LINEAS_A_REPARAR});
`;
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, "/")}` || process.argv[1]?.endsWith("reparar-precio-unitario-fudo.mjs")) {
  const modo = process.argv[2];
  if (modo === "contar") process.stdout.write(sqlContar());
  else if (modo === "aplicar") process.stdout.write(sqlAplicar());
  else {
    process.stderr.write("Uso: node d1/scripts/reparar-precio-unitario-fudo.mjs contar|aplicar\n");
    process.exitCode = 1;
  }
}
