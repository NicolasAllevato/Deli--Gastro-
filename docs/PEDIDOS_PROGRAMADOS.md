# Pedidos programados (reservar para una hora)

El cliente puede pedir por WhatsApp para una hora puntual («2 pizzas para las 21:30», «mañana a las 13»). Sin hora, el pedido
sigue como siempre (lo antes posible).

## Datos

- `orders.scheduled_for` (TEXT, ISO UTC; migración `0036_pedidos_programados.sql`, solo D1). `NULL` = pedido normal.
  Un pedido normal no escribe la columna. Se aplica con `wrangler d1 migrations apply` (ver `MIGRACIONES_D1.md`); **NO** se agrega
  a la 0035 porque eso la marcaría como aplicada. **Aplicarla antes de desplegar la app y el Worker `fudo-gateway`**
  (el cron del gateway ya lee la columna).
- La hora también va al principio de `orders.notes` («PROGRAMADO mié 3/12 21:30 · sin cebolla»): llega a la cocina, al detalle y a Fudo.

## Bot

- `quote_order` acepta `scheduled_for` = «AAAA-MM-DDTHH:mm» en hora de Argentina (UTC-3 fijo). El prompt le da la fecha y hora
  actuales («Ahora: martes 1/12/2026, 20:15») para que resuelva hoy / mañana / día de semana.
- El servidor (`src/lib/scheduling.ts`, `validateSchedule`) valida: formato, anticipación mínima, máximo de días y que la hora
  caiga dentro del horario de atención (`horario_apertura`, `horario_cierre`, `dias_abierto`, también si cruza la medianoche).
  Un pedido programado se acepta con el local cerrado ahora (solo la pausa lo frena). Error: código `schedule_invalid` con el motivo.
- El resumen que ve el cliente muestra «Programado para: mañana a las 13:00»; el cliente confirma con SÍ y elige pago
  (efectivo o Mercado Pago, mismo flujo). Al confirmar se revalida la hora (el reloj siguió corriendo).
- La confirmación en efectivo / el link de pago nombran la hora. Es texto libre dentro de la ventana de 24 h: no hay plantillas nuevas en Meta.
- Precios: igual que siempre (Fudo → app); la hora no toca precios.

### Configuración (`global_config`, todas opcionales)

| Clave | Por defecto | Qué es |
|---|---|---|
| `programados_anticipacion_min` | 30 | minutos mínimos entre el pedido y la hora |
| `programados_max_dias` | 7 | días hacia adelante |
| `programados_aviso_min` | 45 | minutos antes de la hora en que hay que empezar a prepararlo |

## Operación

- Tablero: etiqueta «Programado 21:30» (otro día: «vie 23/10 13:00»), azul mientras espera, naranja «preparar» dentro de la
  ventana, roja «es la hora». No corre el contador ni cuenta como demorado hasta que empieza la ventana de preparación.
  Filtro «Programados (N)».
- Campana de notificaciones: «Pedido programado #X para 21:30» al entrar y «Empezá a preparar el pedido #X» cuando entra en la ventana
  (se calcula al consultar, sin cron nuevo; la campana se refresca cada 30 s).

## Fudo (decisión)

La API de Fudo no tiene hora programada para una venta. Por eso:

1. La hora va en las notas del pedido (comentario de la venta).
2. El envío al gateway (`/sync` al crear) se **omite** para un programado; el cron del `fudo-gateway` (`listRetryable`) lo toma recién
   cuando faltan `programados_aviso_min` minutos para su hora. Así entra a Fudo cuando hay que prepararlo y no horas antes.
3. Las ventas de la app en Fudo que se crean al aceptar el pedido (flujo existente) no cambian: el local acepta cuando empieza a prepararlo.

## Mercado Pago y orden de despliegue

- Un programado solo se puede pagar con Mercado Pago si faltan al menos `programados_anticipacion_min` + 30 min (lo que dura el link);
  si no, el cliente ve el motivo y puede pagar en efectivo o elegir otra hora.
- Si el pago se acredita igual con la hora ya vencida o a menos de 15 min, el pedido se crea (está pagado) con la nota
  «ATENCIÓN INMEDIATA…» al principio, el evento `programado_vencido` en la bitácora, y la campana/tablero lo muestran como
  «Ya es la hora» / rojo. El cron de Fudo lo manda enseguida (ya está dentro de la ventana).
- Orden: **0036 → app + fudo-gateway → whatsapp-bot**. Aun así, lo inmediato no depende de la migración: `listRetryable` y el
  analista reintentan sin `scheduled_for` si la columna no existe, el conteo de «trabados» de Fudo resta cero en ese caso, y el
  seguimiento del cliente no lee la columna. Programar sí necesita la 0036 aplicada.
- «Trabados» (mapeo Fudo y analista) excluyen programados que esperan su hora (hasta `programados_aviso_min` antes).

## No incluido / pendiente

- Portal del cliente (checkout con «Programar para…»): no se hizo; el cambio pasa por el mismo `scheduled_for` de `NewDeliveryOrder`.
- El tope de pedidos activos del bot (`bot_max_active_orders`, 1) sigue contando un programado durante las 3 h siguientes a crearlo.
