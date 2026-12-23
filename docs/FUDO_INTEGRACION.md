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
| `items[].subitems[]` | no | `order_items.fudo_options` | **Preparado, SIN VERIFICAR contra Fudo real (`ENABLE_ORDERS="false"`)**. Cada opción elegida (gusto de la docena, bebida de una promo) viaja como `{productId: fudo_product_id del sabor, productGroupId: group_fudo_id, quantity: qty por unidad, price: precio de la opción}`. Una línea con opciones se expande en `qty` items de cantidad 1 (cada uno con sus subitems) para no depender de si Fudo multiplica los subitems por la cantidad del item; el `price` del item es el base (`unit_price` menos lo que suman las opciones). Ver `buildFudoOrder` en `workers/fudo-gateway/src/payload.ts`. Falta confirmar con una venta real: si el total del item suma los subitems, el `price` y la cantidad. **Grupos propios de la promo (migración 0053, Admin → Promos del día → «Qué elige el cliente»):** lo elegido es parte del precio de la promo y viaja siempre con `price: 0` explícito. Si el producto elegido ya pertenece a un grupo de Fudo vinculado a esa promo va como subitem de ESE grupo (`group_fudo_id` = el de Fudo); si no, va como ítem separado `{product.id real, quantity = por unidad × cantidad de la promo, price: 0}` (`order_items.fudo_options[].as_item = true`, `group_fudo_id = null`) y el comentario del pedido empieza con «Promo X: …» para que cocina sepa a cuál pertenece. El total nunca cambia (la venta sigue sumando lo mismo, así el vínculo por total de la migración 0052 sigue valiendo). **SIN VERIFICAR contra Fudo real**: falta confirmar que Fudo acepta ítems a $0 y no rechaza el subitem. Un `fudo-gateway` anterior a este cambio rechaza esas opciones («Opciones sin mapear a Fudo») en vez de perderlas: el pedido queda con error visible. Por eso el orden de publicación es **migración 0053 → fudo-gateway → app → whatsapp-bot**, y los grupos de una promo se configuran en el admin RECIÉN después de publicar todo (antes de eso el bot no los ofrece y un pedido con opciones propias no puede viajar a Fudo). Si la lectura de los grupos propios falla (no por tabla inexistente), el pedido se rechaza con «No pudimos cargar las opciones de las promos» y en el portal la promo queda «No disponible»: nunca se pide una promo sin elegir. Tope: 30 productos elegidos por unidad de promo (suma de todos los grupos). |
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
| `externalId` | no | `App Dely Web <uuid>` o `App Dely WhatsApp <uuid>` (`orders.id`) | Fudo lo muestra como «Origen» del pedido; el webhook recupera el uuid del final. Probar si Fudo deduplica |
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
| `ORDER-REJECTED` | `Cancelado` | — | Devolución de puntos y reembolso MP (`cancelOrderBySystem` → `settleCancellation`) y aviso `pedido_cancelado` por WhatsApp |
| `ORDER-READY-TO-DELIVER` | `En Camino`* | `ready_at` | *Hoy "En Camino" = listo para despachar |
| `ORDER-DELIVERY-SENT` | `En Camino` | `picked_up_at` | Salió el repartidor |
| `ORDER-CLOSED` | `Finalizados` solo en retiro | `delivered_at` | Retiro: suma puntos y dispara encuesta. **Delivery de la app: no cambia el estado ni suma puntos ni avisa «entregado»**: se entrega en la app (repartidor o tablero); solo queda el evento `fudo_cerrado` en `order_events`, una sola vez |

Cada evento también se registra en `order_events` con `actor = 'fudo'`.

Huecos:
- Verificado en producción (2026-12-22): al eliminar una venta en Fudo no llegó ningún webhook. El estado de un pedido de la app
  también llega por la importación: ver «Venta vinculada» más abajo (la cancelación se aplica por el mismo camino que el webhook).
- Si se cancela en Deli-Gastro (cliente/admin), no podemos avisar a Fudo por API.
- Doble fuente de estado: definir que **Fudo manda** el estado para pedidos sincronizados y el
  tablero de Deli-Gastro no permite moverlos a mano (salvo repartidor/mapa).
- Payload del webhook: el real trae las claves `name` (el evento, p. ej. `ORDER-CONFIRMED`), `createdAt` y `resources`. La forma interna de
  `resources` **todavía no se conoce**: `parseFudoWebhook` acepta array u objeto, id numérico o string, `externalId` y lo anidado en `order`, y solo toma
  recursos de tipo Order (o un único recurso sin tipo); nunca el id de un cliente o ítem. Si no reconoce el cuerpo, el Worker loguea
  (`[fudo.webhook] formato no reconocido`) su estructura —claves y tipos; valores solo de `id`, `type`, `externalId` y del `name` raíz— para ajustar con la próxima prueba.
- Fudo autoconfirma casi al instante y el aviso puede llegar antes de que `markSent` guarde `fudo_order_id`: la app busca primero por el uuid (`externalId`)
  y, si solo hay id numérico, solo entre pedidos que no son `channel = 'fudo'` (el id de `/orders` y el de una venta son espacios distintos).
  Si la app responde 404 el Worker contesta 503 para que Fudo reintente (los 5xx de la app siguen dando 502).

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

- **Secretos del Worker** (`wrangler secret bulk`, nunca en el repo): `FUDO_API_KEY`, `FUDO_API_SECRET`, `FUDO_GATEWAY_SECRET`. Los de integraciones (`FUDO_CLIENT_ID/SECRET`, `FUDO_INTEGRATOR_TOKEN`) se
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
5. El id devuelto por `/orders` **no** es el id de la venta en la API pública (verificado el 2026-12-22: pedido 1606 ↔ venta 51512). La importación las empareja por total, teléfono y hora: ver «Venta vinculada».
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
- Las ventas que la app creó en Fudo (`orders.fudo_sale_id`) y las vinculadas (`orders.fudo_linked_sale_id`) no se vuelven a importar.
- Una venta importada como delivery/take away que después pasa a salón (`EAT-IN`) sigue su estado (CLOSED → «Finalizados», CANCELED → «Cancelado») sin tocar total ni líneas; las `EAT-IN` nuevas no se importan. Como el listado solo pide `DELIVERY` y `TAKEAWAY`, la corrida completa relee por id hasta 10 pedidos `fudo` abiertos que el listado no devolvió, tanto de fuera de las 48 h como de dentro.

### Venta vinculada (migración 0052)

Un pedido de la app enviado por `POST /orders` aparece en la API pública como una venta DELIVERY con otro id. Para no importarla de nuevo
(duplicado y puntos dos veces), `workers/fudo-gateway/src/app-link.ts` vincula cada venta DELIVERY nueva con un pedido de la app (`channel <> 'fudo'`) y guarda `orders.fudo_linked_sale_id`
(columna aparte de `fudo_sale_id`, que sigue siendo la venta creada por la API pública para pagos, cierre y anulación):
- pedido `sent` sin vínculo con el mismo total en centavos, los mismos últimos 10 dígitos del teléfono del cliente y `|createdAt − fudo_synced_at| ≤ 120 s`; uno a uno (gana el más cercano en hora);
- envío «Envío sin confirmar» reciente (menos de 5 min desde el claim; `claimOrder` guarda su hora en `fudo_synced_at` y `markSent` la pisa con la del envío; no se usa `updated_at`, que cambia con cualquier toque del tablero; los claims anteriores a este cambio no tienen hora y no se vinculan): la venta **no se importa** en esa corrida; pasados 5 min se vincula (ventana de 10 min);
- envío dudoso «Puede haberse creado en Fudo»: se vincula en cuanto aparece la venta con esos datos (un pedido ya cancelado no cuenta).

La corrida lee primero los pedidos `skipped` y después los `sent`, para que un `markSent` entre las dos consultas no deje al pedido fuera de las dos.

El estado de una venta vinculada se lleva al pedido de la app con un POST firmado a `/api/integrations/fudo/status` (`orderId` + evento equivalente: CANCELED → `ORDER-REJECTED`,
PAYMENT-PROCESS → `ORDER-CONFIRMED`, READY-TO-DELIVER → `ORDER-READY-TO-DELIVER`, DELIVERY-SENT → `ORDER-DELIVERY-SENT`, CLOSED → `ORDER-CLOSED`), tanto en la sync como en la revisión diaria de anuladas.
Solo avanza y no reenvía si el pedido ya está en ese estado (el CLOSED de un delivery se envía hasta que existe la constancia `fudo_cerrado`). Con eso se reusan aviso al cliente, devoluciones y reversas de `applyFudoStatus`; nunca se escribe `status` por SQL.
Orden de publicación: **migración 0052 → app → Worker**. 

### Anulación de un pedido ya entregado

Si la venta se anula en Fudo (webhook `ORDER-REJECTED`, sync o revisión de anuladas tarde) cuando el pedido de la app ya está «Finalizados», pasa a «Cancelado»
(`applyFudoStatus` con `cancelOrderBySystem(..., { fromFinalized: true })`; ningún otro uso de `cancelOrderBySystem` cancela un «Finalizados», y el cliente y el tablero no tienen esta salida):
se devuelven una sola vez los puntos y el saldo canjeados, se revierten los puntos ganados (`reverseEarnedPoints`, idempotente) y se manda `pedido_cancelado` una vez.
Si el cliente ya gastó los puntos ganados, se revierte hasta lo que tiene (nunca queda en negativo) y la diferencia queda en `audit_log`.
Mercado Pago: en este caso **no** se reembolsa solo; queda el evento `reembolso_manual` en `order_events` y la devolución se hace a mano desde Mercado Pago.
En los pedidos todavía abiertos el reembolso sigue siendo automático. Los pedidos `channel = 'fudo'` ya «Finalizados» siguen cancelándose por la importación (`planSalesImport`), como antes.

### Aviso de cancelación

Plantilla `pedido_cancelado` (utilidad, `src/lib/whatsapp/templates.ts`; hay que darla de alta y aprobarla en Meta: sin eso el envío falla sin afectar el pedido).
Se manda una sola vez (el historial de la conversación evita el repetido) cuando un pedido que no es de Fudo pasa a «Cancelado» por el webhook/la importación, por el admin o por el cliente en el portal.
- Sin cambios no se escribe nada en `orders` (los triggers de `live_versions` avisan en vivo ante cualquier UPDATE).

### Líneas refrescadas y descuentos (migración 0050)

- Cada corrida compara los ítems que Fudo informa con las líneas guardadas de los pedidos ya importados (producto, cantidad e importe de línea, solo ítems a precio mayor que 0). Si difieren (ítem agregado, anulado o cambiado por otro), un único batch D1 borra las líneas, inserta las nuevas y actualiza `items_desc`; hasta 15 pedidos por corrida. No refresca ventas anuladas ni respuestas incompletas (falta algún ítem): nunca se borra con datos parciales. Si se anulan todos los ítems quedan cero líneas y `items_desc` vuelve a `Venta Fudo #<id>`.
- El descuento sale de `include=...,discounts.discountTemplate` (monto fijo o porcentaje sobre el ítem o sobre los ítems no anulados, con tope `maxAmount`; un descuento anulado no cuenta). Se guarda en `orders.discount_cents` y `discount_label` («20 %»). El `total` ya viene con el descuento aplicado: los ingresos no cambian. Si Fudo rechaza `discounts` con 400, la sync sigue sin ese dato y no pisa con 0 un descuento ya guardado.
- Completado histórico: `scripts/backfill-fudo-descuentos.mjs --desde= --hasta= --salida=archivo.sql [--ventas=id,id]` no escribe en D1; genera el .sql para correr con `wrangler d1 execute deli-gastro --remote --file=…` (cuenta Opsyn-La gambeta Dely).
- Orden de publicación: **migración 0050 → Worker `fudo-gateway` → app**. El Worker nuevo lee y escribe las columnas nuevas y la app las pide en sus consultas: sin la migración fallan.
