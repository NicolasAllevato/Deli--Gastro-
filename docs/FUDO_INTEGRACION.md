# Integración Fudo ↔ Deli-Gastro (Opsyn Dely)

Fuente: especificación OpenAPI oficial `https://integrations.fu.do/fudo/v1/openapi.yml`
(la que renderiza `dev.fu.do/integrations-api`) y el artículo de soporte
"Integración de pedidos externos vía APIs". Leída el 2026-10-20.

## 1. Qué ofrece la API de integraciones

| Acción | Endpoint | Uso para nosotros |
|---|---|---|
| Obtener token | `POST /auth` (`clientId`, `clientSecret`) | Token de 24 h; renovar antes de vencer |
| Listar productos | `GET /products` | Mapear nuestro catálogo a los IDs de Fudo (incluye modificadores) |
| Listar categorías | `GET /product-categories` | Mapear categorías |
| Crear pedido | `POST /orders` | Enviar a Fudo cada pedido nuestro (web y WhatsApp) |
| Webhooks | `ORDER-REJECTED`, `-CONFIRMED`, `-READY-TO-DELIVER`, `-DELIVERY-SENT`, `-CLOSED` | Traer a Deli-Gastro los cambios de estado hechos en Fudo |

Base URL: `https://integrations.fu.do/fudo`

Cabeceras en cada llamada autenticada:
- `Fudo-External-App-Authorization: Bearer <token>`
- `Fudo-Integrator-Token: <token>` (sin `Bearer`). Lo emite Fudo a integradores registrados;
  si falta o no coincide → `401`.

Webhooks: cabecera `fudo-signature` = HMAC-SHA256 hex del **cuerpo crudo**, firmado con el
`clientSecret`. Solo llegan para pedidos creados por esta API.

**No hay**: lectura de pedidos/ventas, cancelación desde la integración, edición de pedidos,
stock, clientes. Para eso Fudo menciona "una API más extensa" (`soporte@fu.do`).

## 2. Mapeo de pedido: Deli-Gastro → `POST /orders`

| Fudo (`order.*`) | Obligatorio | Deli-Gastro | Notas |
|---|---|---|---|
| `items[].product.id` | sí | `products.id` (uuid) | **Falta tabla de mapeo** uuid ↔ id entero de Fudo |
| `items[].quantity` | sí | `PricedOrder.lines[].qty` | |
| `items[].price` | sí | `PricedOrder.lines[].price` | Precio unitario nuestro |
| `items[].comment` | no | — | Máx. 254 |
| `items[].subitems[]` | no | `order_items.fudo_options` | **Preparado, SIN VERIFICAR contra Fudo real (`ENABLE_ORDERS="false"`)**. Cada opción elegida (gusto de la docena, bebida de una promo) viaja como `{productId: fudo_product_id del sabor, productGroupId: group_fudo_id, quantity: qty por unidad, price: precio de la opción}`. Una línea con opciones se expande en `qty` items de cantidad 1 (cada uno con sus subitems) para no depender de si Fudo multiplica los subitems por la cantidad del item; el `price` del item es el base (`unit_price` menos lo que suman las opciones). Ver `buildFudoOrder` en `workers/fudo-gateway/src/payload.ts`. Falta confirmar con una venta real: si el total del item suma los subitems, el `price` y la cantidad. |
| `type` | sí | `delivery` | El retiro (`pickup`) NO se manda por esta vía: la app no lo marca `pending` y el Worker no lo toma. `payload.ts` conserva el soporte. |
| `typeOptions.address` | sí* | `orders.delivery_address` | lat/lng no viajan; ir en `comment` si sirve |
| `typeOptions.expectedTime` | no | — | Podemos mandar hora estimada |
| `customer.name` | sí (si va customer) | `clients` (nombre) | Máx. 90 |
| `customer.phone` | no | `clients` / WhatsApp | Máx. 90 |
| `customer.email` | no | `clients` | |
| `shippingCost` | no | `orders.delivery_fee` | |
| `discounts[].amount` | no | descuento del canje de puntos (`AppliedReward.discount`) | Monto fijo |
| `payment.total` | sí (si va payment) | `orders.total` | |
| `payment.paymentMethod.id` | no | `orders.payment_method` (Efectivo/Tarjeta/Mercado Pago) | **Falta mapeo** a IDs de medios de pago de Fudo (la API pública no los lista) |
| `externalId` | no | `orders.id` (uuid) | Clave para cruzar webhooks; probar si Fudo deduplica |
| `comment` | no | `orders.notes` | Máx. 254 (nuestro `notes` admite 300 → recortar) |
| `people` | no | — | |

Respuesta `201` → `order.id` (entero). Guardarlo en `orders.fudo_order_id`.
Errores: `400` (con `dataPointer`) y `422`.

### Bloqueo de modelo de datos
`orders` solo guarda `items_desc` (texto). Las líneas estructuradas existen únicamente al
cotizar (`PricedOrder.lines` en `src/lib/orders-create.ts`) y no se persisten (tampoco en
`OrderSnapshot` de `payment_intents`). Para enviar a Fudo hay que:
1. Agregar al snapshot las líneas (`productId`, `qty`, `price`) y persistirlas
   (tabla `order_items` o columna `items jsonb` en `orders`).
2. Enviar a Fudo justo después de crear el pedido (`placeOrder`), tanto en efectivo
   como en el webhook de Mercado Pago.

## 3. Mapeo de estados: webhooks Fudo → `orders.status`

| Evento Fudo | `orders.status` | Timestamp | Comentario |
|---|---|---|---|
| (pedido creado) | `Recibidos` | `created_at` | Estado inicial nuestro y pendiente en Fudo |
| `ORDER-CONFIRMED` | `En Preparación` | `accepted_at` | Cocina aceptó en Fudo |
| `ORDER-REJECTED` | `Cancelado` | — | Disparar devolución de puntos y reembolso MP (`cancelOrderBySystem` → `settleCancellation`) |
| `ORDER-READY-TO-DELIVER` | `En Camino`* | `ready_at` | *Hoy "En Camino" = listo para despachar |
| `ORDER-DELIVERY-SENT` | `En Camino` | `picked_up_at` | Salió el repartidor |
| `ORDER-CLOSED` | `Finalizados` | `delivered_at` | Suma puntos, dispara encuesta |

Cada evento también se registra en `order_events` con `actor = 'fudo'`.

Huecos:
- No hay evento de cancelación posterior a confirmar. Si cancelan en Fudo después de confirmar,
  no nos enteramos.
- Si se cancela en Deli-Gastro (cliente/admin), no podemos avisar a Fudo por API.
- Doble fuente de estado: definir que **Fudo manda** el estado para pedidos sincronizados y el
  tablero de Deli-Gastro no permite moverlos a mano (salvo repartidor/mapa).
- Payload del webhook no está documentado: hay que capturar uno real en pruebas.

## 4. Lectura de ventas de Fudo (delivery, salón, otros canales)
No es posible con esta API. Opciones:
1. Pedir acceso a la API extendida de Fudo (`soporte@fu.do`) — preferida.
2. Exportes/reportes de Fudo importados periódicamente.

## 5. Cambios técnicos previstos (cuando se apruebe)
- Migración: `orders.fudo_order_id bigint unique`, `orders.fudo_sync_status`
  (`pending|sent|failed`), `orders.fudo_error`; tabla `fudo_product_map`
  (`product_id uuid` ↔ `fudo_product_id int`); líneas de pedido persistidas.
- Secretos (Worker / Vercel env): `FUDO_CLIENT_ID`, `FUDO_CLIENT_SECRET`, `FUDO_INTEGRATOR_TOKEN`.
- Cliente Fudo con caché del token (24 h) y reintentos con `externalId`.
- Endpoint/Worker de webhooks con verificación HMAC del cuerpo crudo y respuesta idempotente.
- Pantalla admin para mapear productos (usa `GET /products`) y medios de pago.

## 6. Qué pedir a Fudo
- Aprobación de la integración de pedidos externos.
- `Fudo-Integrator-Token` para OPSYN: no hace falta para pedidos delivery (confirmado por Fudo el 2026-12-09); el Worker lo manda solo si `FUDO_INTEGRATOR_TOKEN` existe.
- IDs de medios de pago (o cómo obtenerlos).
- Ejemplo de payload de cada webhook.
- Si `externalId` deduplica pedidos.
- Entorno de pruebas / cuenta sandbox.
- Acceso a la API extendida para leer ventas.

## 7. Implementación (2026-10-24)

Migración `017_order_items_fudo.sql`: tabla `order_items`, columnas `orders.fudo_*`,
tablas `fudo_product_map` y `fudo_payment_map`.

Flujo:
1. `placeOrder` guarda las líneas en `order_items`. Si `FUDO_GATEWAY_URL` está configurada y el pedido es delivery,
   marca el pedido `fudo_sync_status = 'pending'` y llama al Worker (`POST /sync`).
2. Worker `workers/fudo-gateway`: toma el pedido (lock optimista con `fudo_attempts`), arma el
   cuerpo (`src/payload.ts`) con los mapeos y hace `POST /orders` en Fudo. El token se cachea en KV 23 h.
   Resultado: `sent` (+ `fudo_order_id`), `failed` (se reintenta por cron cada 5 min, hasta 6 veces) o
   `skipped` (falta mapeo, opciones sin mapear, sin dirección, importes que no cierran, o Fudo rechazó con 400/422: se corrige y se vuelve a `pending` a mano).
   Interruptor `ENABLE_ORDERS` (apagado por defecto, separado de `ENABLE_WRITES`): apagado, `syncOrder` devuelve `disabled`
   sin tocar el pedido (cubre `/sync` y el cron); `ORDERS_TEST_ID` deja pasar solo ese pedido.
   Nunca se crea el pedido dos veces: al tomarlo, el mismo PATCH lo deja `skipped` («Envío sin confirmar»); solo
   `markSent`/`markFailed` lo pisan. Un resultado dudoso (timeout de 15 s, error de red en el POST, 5xx, 2xx sin `order.id`)
   queda `skipped` con «Puede haberse creado en Fudo: revisar antes de reenviar». Se reintenta solo ante fallo de `/auth` o 401/403/404/429.
   El cron solo toma pedidos de las últimas 2 h (los programados, hasta 2 h después de su hora) y nunca cancelados;
   los del bot (`whatsapp`) solo con `bot_orders_fudo_enabled`. Un pedido con `fudo_sync_status` no nulo no crea además una venta por la API pública.
3. Webhooks de Fudo → `POST <worker>/webhook` (firma `fudo-signature` con el clientSecret) →
   el Worker reenvía firmado a la app `POST /api/integrations/fudo/status`, que aplica el estado
   (`src/lib/fudo/status.ts`) con aviso por WhatsApp, puntos y devoluciones. Solo avanza; los repetidos se ignoran.
4. `GET <worker>/products` y `/product-categories` (firma HMAC del path) para la pantalla de mapeo.

Firmas app ↔ Worker: HMAC-SHA256 hex del cuerpo, header `x-gateway-signature`, secreto `FUDO_GATEWAY_SECRET`.

Puesta en marcha:
```bash
cd workers/fudo-gateway
npx wrangler kv namespace create FUDO_KV      # pegar el id en wrangler.toml
npx wrangler secret put FUDO_CLIENT_ID
npx wrangler secret put FUDO_CLIENT_SECRET
# FUDO_INTEGRATOR_TOKEN: opcional, no hace falta para delivery
npx wrangler secret put FUDO_GATEWAY_SECRET
npx wrangler secret put SUPABASE_URL
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
npx wrangler deploy
```
En Vercel: `FUDO_GATEWAY_URL` (URL del Worker) y `FUDO_GATEWAY_SECRET` (el mismo). En el panel de Fudo,
la URL de webhooks es `<worker>/webhook`.

Pantalla admin de mapeo: HECHA en `/admin/fudo` (Configuración > Fudo; API `/api/admin/fudo-map`).
- Productos: input de id con sugerencias del catálogo de Fudo (`GET /products` vía el Worker, forma real
  `{ products: [{ id, name, active, ... }] }`). Si el catálogo está disponible, el servidor valida que el id exista
  (400 si no) y guarda el nombre del catálogo.
- Medios de pago: la API de Fudo NO tiene endpoint para listarlos; los ids se piden a Fudo y se cargan a mano.
- Al guardar productos, los pedidos `skipped` por "Productos sin mapear a Fudo" de las últimas 2 h se reencolan a
  `pending` (con `fudo_attempts = 0`) y el Worker los reenvía en su próximo cron.

Pendiente: ajustar `parseFudoWebhook` con el
primer webhook real (queda en los logs del Worker); confirmar con Fudo si `externalId` deduplica
(si deduplica, se podrían reintentar solos los envíos dudosos, que hoy quedan para revisar a mano).

## Sincronización del catálogo (migración 022)

Fudo manda en **nombre, precio, disponibilidad y categoría**; la app conserva foto, descripción y puntos.

- **Quién:** el Worker `fudo-gateway` (`src/catalog.ts` es el plan puro, `src/catalog-sync.ts` aplica). Corre dentro del cron
  existente cada 15 min y a pedido con el botón «Sincronizar catálogo ahora» de `/admin/fudo` (`POST /api/admin/fudo-sync`
  → `POST /catalog-sync` del Worker, firmado con el path).
- **Cómo vincula:** por `fudo_id` (único en `products` y `categories`). La primera vez, un producto o categoría manual con el
  mismo nombre (sin tildes ni mayúsculas) se vincula en vez de duplicarse. Lo que no figura en Fudo y estaba vinculado se
  **desactiva** (nunca se borra); con catálogo vacío no se desactiva nada. Lo manual sin vincular no se toca.
- **Auto-mapeo:** cada producto vinculado se escribe en `fudo_product_map`, así los pedidos ya no quedan `skipped` por falta de mapeo.
- **Precio ausente:** si Fudo no informa precio, no se pisa el de la app; un producto nuevo sin precio nace inactivo con precio 0.
- **Solo lectura en la app:** `PATCH /api/products` descarta esos cuatro campos si el producto tiene `fudo_id` (409 si no queda
  nada por guardar) y `DELETE` se rechaza. El formulario y la lista del admin lo muestran deshabilitado.
- **Bitácora:** `fudo_sync_runs` (una fila por corrida con cambios o con error).
- **Por verificar con la API real:** los nombres de campo de `GET /products` (precio, categoría). El parser acepta forma plana y
  JSON:API (`price`, `productCategoryId`/`categoryId`/`category.id`, `relationships`). Si Fudo usa otros, se ajusta `catalog.ts`.
- **Promos/combos:** la API pública no los expone; si llegan como productos se importan como tales. Pedir la API extendida a soporte@fu.do si hacen falta.
- **Orden de despliegue (obligatorio):** 1) migración `022_fudo_catalogo.sql`, 2) Worker `fudo-gateway`, 3) app. Si la app sale antes,
  editar o borrar productos devuelve 500 (el `PATCH`/`DELETE` leen `products.fudo_id`).
- **Guardarraíl:** si Fudo devuelve menos de la mitad de los productos vinculados activos (con 4 o más vinculados), el sync NO
  desactiva nada y lo registra en el log (`deactivationBlocked`). Protege de listados paginados o de un cambio de formato.
- **Límites conocidos:** el sync lee hasta 1000 filas por tabla (límite de PostgREST) y no pagina el listado de Fudo (por confirmar
  con la API real). Las categorías sincronizadas todavía se pueden renombrar o borrar desde la app (Fudo las pisa o recrea).
  El sync y el reintento de pedidos comparten invocación del cron: en el plan Free de Workers (50 subrequests) conviene confirmar el plan.


## Catálogo por la API pública de Fudo (vigente desde 2026-11-03)

El catálogo NO usa la API de integraciones (la de integraciones, para pedidos, no necesita integrator token en delivery) sino la **API pública**:
`POST https://auth.fu.do/api` con `{apiKey, apiSecret}` devuelve `{token, exp}` (24 h) y los datos salen de
`https://api.fu.do/v1alpha1/<recurso>` con `Authorization: Bearer`. Es JSON:API y **paginada** (`page[size]` y `page[number]`;
el Worker pagina de a 100 hasta una página corta y rechaza un listado que llegue a 6000 sin cortar).

- **Secretos del Worker** (`wrangler secret bulk`, nunca en el repo): `FUDO_API_KEY`, `FUDO_API_SECRET`, `FUDO_GATEWAY_SECRET`,
  `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`. Los de integraciones (`FUDO_CLIENT_ID/SECRET`, `FUDO_INTEGRATOR_TOKEN`) se
  agregan cuando Fudo los asigne; solo sirven para enviar pedidos.
- **Worker desplegado:** `https://fudo.la-gambeta.com` (cuenta «Opsyn-La gambeta Dely»). `CATALOG_CRON = "1"` en
  `wrangler.toml` prende el sync automático cada 15 min.
- **Simulacro sin escribir:** `POST /catalog-sync?dry=1` con `x-gateway-signature` = HMAC-SHA256 hex del texto `/catalog-sync`
  con `FUDO_GATEWAY_SECRET`. Devuelve cuántos crearía, actualizaría y desactivaría.
- **Qué se sincroniza** (`catalog.ts`): solo productos con `sellAlone !== false`, fuera de las categorías «Opciones»,
  «Modificadores genéricos» y «Productos genéricos». Un producto NUEVO solo se crea si está activo y tiene precio > 0; una
  categoría nueva solo si tiene algún producto. Las «Promos» de Fudo son una categoría más (26 al 2026-11-03).
- **Primera carga (2026-11-03):** 5 categorías (Platos Principales, Bebidas, Promos, Cafetería, Postres) y 120 productos,
  todos con `fudo_product_map`. Los 3 productos y 3 categorías de ejemplo de la semilla se desactivaron.
- **Medios de pago de Fudo** (para `fudo_payment_map` cuando haya pedidos): 1 Efectivo, 14 Mercado pago, 6 Payway; los de
  PedidosYa y Rappi figuran inactivos.
- **Otros recursos de la API pública** (todos responden 200): `sales`, `items`, `payment-methods`, `discounts`, `promotions`,
  `customers`. Sirven para traer los productos vendidos; todavía sin implementar.
- **Gotcha:** `rest()` del Worker fallaba con las respuestas vacías de `Prefer: return=minimal` («Unexpected end of JSON
  input»); corregido, y con eso la bitácora `order_events` deja de fallar en silencio.

## 8. Prueba controlada y activación

1. Avisar al local: va a llegar un pedido de prueba a Fudo.
2. Desplegar el Worker con `ENABLE_ORDERS = "false"` y conectar `FUDO_GATEWAY_URL` y `FUDO_GATEWAY_SECRET` en `opsyn-dely`.
   Ojo: desde ese momento cada delivery nuevo queda `pending` y no se envía (el local lo sigue cargando a mano).
3. Crear el pedido de prueba en el portal, poner su uuid en `ORDERS_TEST_ID` y volver a desplegar el Worker: lo manda el cron siguiente (hasta 5 min).
4. Revisar en Fudo: tipo delivery, subitems, precio y medio de pago. Probar también un pedido con total 0 (saldo a favor).
5. Comprobar que el id devuelto por `/orders` es el mismo id de la venta en la API pública: `sales-sync` cruza solo por `fudo_order_id`; si difiere, importaría un duplicado.
6. Cancelar la prueba en Fudo.
7. Cerrar los que quedaron en espera, que el local ya cargó a mano: pasar a `skipped` los `pending` con `fudo_attempts = 0`,
   con `fudo_error = 'Creado con el envío apagado'`. Sin este paso, el cron mandaría otra vez los de las últimas 2 h.
8. Recién entonces `ENABLE_ORDERS = "true"` (y quitar `ORDERS_TEST_ID`).

### Por qué no se usa la API pública para crear pedidos

Su especificación (`https://api.fu.do/v1alpha1/openapi.yml`, revisada el 2026-12-11) no incluye `POST /sales`: solo lectura y `PATCH`.
Probado ese día con un usuario Admin y una mesa de la zona «Delivery app»: 403 `forbidden`. Sí permite `POST /items`, `/subitems` y
`/payments` sobre una venta ya abierta. `src/sales-write.ts` depende de `POST /sales`: no sirve mientras Fudo no lo habilite.

## Importación de ventas por la API pública (delivery y take away)
- La API pública solo tiene `EAT-IN`, `TAKEAWAY` y `DELIVERY` (filtrar `COUNTER` da 400): el mostrador llega como `TAKEAWAY`.
- El cron del Worker corre **cada minuto**. En los minutos múltiplos de 5 hace el ciclo completo: reintentos de pedidos (`listRetryable`), ventas de las últimas 48 h y relectura por id de hasta 10 pedidos abiertos más viejos que esa ventana. En los demás minutos solo lee ventas de las últimas 6 h (un take away dura ~1 min y no debe quedar «en preparación» hasta 5 min después de cerrado). Catálogo cada 15 min y clientes en el minuto 0.
- Una venta anulada en Fudo (`CANCELED`) pasa el pedido a «Cancelado» aunque ya estuviera «Finalizados».
- Revisión diaria de anuladas tarde (`workers/fudo-gateway/src/canceled-review.ts`, 05:02 hora de Argentina = 08:02 UTC, con `SALES_CRON=1`): la ventana de 48 h no alcanza a una venta anulada días después de cerrarse. Lista las `CANCELED` de los últimos 60 días (`filter[saleState]=in.(CANCELED)`; `eq.` da 400), pasa a «Cancelado» las que la app ya tiene (no inserta) y devuelve los puntos con la reversa idempotente de siempre.
- Las ventas que la app creó en Fudo (`orders.fudo_sale_id`) no se vuelven a importar.
- Sin cambios no se escribe nada en `orders` (los triggers de `live_versions` avisan en vivo ante cualquier UPDATE).

### Líneas refrescadas y descuentos (migración 0050)

- Cada corrida compara los ítems que Fudo informa con las líneas guardadas de los pedidos ya importados (producto, cantidad e importe de línea, solo ítems a precio mayor que 0). Si difieren (ítem agregado, anulado o cambiado por otro), un único batch D1 borra las líneas, inserta las nuevas y actualiza `items_desc`; hasta 15 pedidos por corrida. No refresca ventas anuladas ni respuestas incompletas (falta algún ítem): nunca se borra con datos parciales. Si se anulan todos los ítems quedan cero líneas y `items_desc` vuelve a `Venta Fudo #<id>`.
- El descuento sale de `include=...,discounts.discountTemplate` (monto fijo o porcentaje sobre el ítem o sobre los ítems no anulados, con tope `maxAmount`; un descuento anulado no cuenta). Se guarda en `orders.discount_cents` y `discount_label` («20 %»). El `total` ya viene con el descuento aplicado: los ingresos no cambian. Si Fudo rechaza `discounts` con 400, la sync sigue sin ese dato y no pisa con 0 un descuento ya guardado.
- Completado histórico: `scripts/backfill-fudo-descuentos.mjs --desde= --hasta= --salida=archivo.sql [--ventas=id,id]` no escribe en D1; genera el .sql para correr con `wrangler d1 execute deli-gastro --remote --file=…` (cuenta Opsyn-La gambeta Dely).
- Orden de publicación: **migración 0050 → Worker `fudo-gateway` → app**. El Worker nuevo lee y escribe las columnas nuevas y la app las pide en sus consultas: sin la migración fallan.
