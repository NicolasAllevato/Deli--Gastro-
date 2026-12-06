---
name: verify
description: Cómo levantar Deli-Gastro en local y manejar los flujos de WhatsApp/OpenWA para verificar cambios en vivo.
---

# Verificar Deli-Gastro en vivo

## Levantar
- `npm run dev` → http://localhost:5178 (Turbopack; tarda ~20 s en estar listo en esta PC).
- Si el puerto 5178 queda tomado por un `node` huérfano (EADDRINUSE): cerrarlo con `taskkill /PID <pid> /T /F`.
- Login: `admin.prueba@deligastro.test` (credenciales en el TXT de usuarios de prueba, gitignored). El modo demo usa una base en memoria e ignora OpenWA.

## WhatsApp por OpenWA (canal QR de pruebas)
- Variables: `OPENWA_URL` (https), `OPENWA_API_KEY`, `OPENWA_SESSION_ID`, `OPENWA_WEBHOOK_SECRET` (y opcional `OPENWA_WEBHOOK_URL`) en `.env.local` y como secrets de la app y del Worker `whatsapp-bot`. El proveedor ya no es una variable: se elige en Admin → WhatsApp (`global_config.whatsapp_proveedor`, por defecto meta). Cargarlas con `set -a; . ./.env.local; set +a` y nunca imprimirlas.
- Conectar el número de prueba: en Admin → WhatsApp (solo dueño), tarjeta «Número de prueba (OpenWA)»: «Mostrar QR» (se refresca solo), «Iniciar sesión» si está desconectada y «Conectar webhook al bot» (borra los webhooks de la sesión, crea el del bot y lo prueba).
- Estado de la sesión: `GET $OPENWA_URL/api/sessions/$OPENWA_SESSION_ID` (header `X-API-Key`). Historial: `GET /api/audit?limit=N`.
- El webhook de OpenWA ahora va al Worker del bot (`https://bot.la-gambeta.com/openwa/webhook`), no a la app. Simular un evento: POST ahí con `X-OpenWA-Signature: sha256=<HMAC del body con OPENWA_WEBHOOK_SECRET>` y un `timestamp` ISO reciente (±5 min) en el sobre; solo se procesa con el proveedor en openwa. Eventos: `message.received`, `message.sent`, `message.ack`.
- Re-registrar el webhook a mano: `DELETE /api/sessions/<s>/webhooks/<id>` (204) de los viejos, POST `/api/sessions/<s>/webhooks` con `{url, events, secret}` y `POST /api/sessions/<s>/webhooks/<id>/test` → 200 `{success, statusCode}` (statusCode = respuesta del bot; 403 si el proveedor es meta) (la tarjeta del admin hace lo mismo).
- Revisar lo guardado: tablas `wa_conversations` y `wa_messages` (proyecto Supabase `wlznhichyivfcqwbosyi`). Usar wamids `VERIFY…` y un teléfono falso (`5490000000099`), y borrarlos al terminar.

## Gotchas
- La app ya no reactiva sola la sesión de OpenWA: si queda desconectada, usar «Iniciar sesión» en la tarjeta del admin.
- Enviar desde Conversaciones manda un WhatsApp real: solo hacerlo hacia el teléfono de prueba del usuario y con su permiso.
