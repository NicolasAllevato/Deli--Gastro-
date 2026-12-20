# Runbook: corte de Supabase a Cloudflare D1

> **Documento histórico.** Desde el corte a Cloudflare D1 (2026-11-15) ni la app ni los Workers usan Supabase ni Hyperdrive. Lo vigente está en `docs/MIGRACIONES_D1.md` y en la sección de Cloudflare de `AGENTS.md`.

> Los scripts de copia que cita (`copiar-usuarios-d1.mjs`, `migrar-datos-d1.mjs`) se borraron del repo; quedan en el historial de git.

Cuenta única: **Opsyn-La gambeta Dely** (`e7351dd776e005da826ba6f2a5aae4c1`). Base D1: `deli-gastro` (`8e293f66-d614-4519-8514-be4dd6a3ac44`).
Nada de este runbook se ejecuta sin **OK explícito del usuario** en cada etapa. Supabase no se desactiva hasta que el corte esté validado; además, el sistema de recetas/insumos sigue viviendo ahí.

Interruptor: `DATA_BACKEND` = `supabase` → `dual` → `d1`, en la app (`wrangler.jsonc`) y en los Workers `whatsapp-bot` y `fudo-gateway` (`wrangler.toml`).

| Etapa | Fuente de verdad | Qué pasa |
|---|---|---|
| `supabase` (hoy) | Supabase | D1 no se toca. |
| `dual` | Supabase | Cada escritura se copia a D1 (espejo); las lecturas migradas comparan con D1 en sombra y registran diferencias sin PII (`[d1-shadow]`, `[d1-mirror]`). |
| `d1` | D1 para las lecturas migradas | Las lecturas por la capa salen de D1. **Las escrituras de las rutas no portadas siguen yendo primero a Supabase** (ver "Bloqueante"). |

## Bloqueante antes de apagar Supabase (para la app)

Hoy el modo `d1` todavía depende de Supabase: muchas rutas escriben en Supabase y después copian a D1 (pedidos, repartidores, pagos, puntos, WhatsApp, Fudo, configuración). Para dejar de usar Supabase en la app falta:

1. Portar a la capa `src/lib/data` las escrituras con su lógica de negocio (transiciones, asignación, habilitación, aprobación de pagos con `version`, canje de puntos con `idempotency_key`), con tests de autorización como hasta ahora.
2. Workers: pasar de PostgREST/Hyperdrive a escribir directo en D1.
3. ~~Activar Better Auth~~ (etapa 3): con `DATA_BACKEND=d1`, `/api/auth/*` es Better Auth (con Supabase responde 404), el proxy, `requireAuth` y las páginas leen su sesión, el ingreso y la salida van por `/api/auth`, y los repartidores abren sesión por un endpoint SERVER_ONLY tras validar el PIN. Alta pública cerrada; los usuarios copiados entran por `/recuperar` (link de un uso, 15 min, cierra las otras sesiones). Sin OAuth ni link mágico.
4. ~~Quitar Realtime~~ (etapa 4): con `NEXT_PUBLIC_DATA_BACKEND=d1` las pantallas en vivo consultan `/api/live/version` cada 5 s (pestaña oculta: en pausa). Las versiones las suman triggers de D1 (migración 0006) en orders, courier_shifts, wa_conversations, wa_messages y wa_campaigns, así que cubren también a los Workers. La versión no trae datos y se autoriza por topic (cliente: solo sus pedidos; repartidor: orders y courier_shifts; admin: todo).

Hasta completar 1–4, el corte llega a `d1` **con Supabase vivo**.

## 0. Preparación (una vez)

- [ ] Migración 031 aplicada en Supabase (hoy **no** lo está) y D1 al día: `d1/schema/0001_inicial.sql` + `d1/migrations/0002`…`0006` (0004 = `user.phone`, 0005 = `user.legal_version`, 0006 = `live_versions` + triggers).
- [ ] `wrangler whoami` en la cuenta e7351. Desde `~`, siempre con `env -u CLOUDFLARE_API_TOKEN CLOUDFLARE_ACCOUNT_ID=e7351dd776e005da826ba6f2a5aae4c1`.
- [ ] Workers desplegados con `--config <ruta absoluta>/wrangler.toml`, comprobando `Uploaded <worker>`.
- [ ] Secretos como Worker secrets (nunca en D1): `COURIER_PIN_SECRET` (PIN; los hashes viejos migran solos al próximo ingreso), `BETTER_AUTH_SECRET` (≥ 32), los de `integration_secrets`.
- [ ] Better Auth: `BETTER_AUTH_SECRET` (Worker secret de la app, ≥ 32), `BETTER_AUTH_URL=https://opsyndely.la-gambeta.com` y, en el **build**, `NEXT_PUBLIC_DATA_BACKEND` igual a `DATA_BACKEND` (el navegador decide por ahí a dónde manda el ingreso). Correo de recuperación: binding `EMAIL` o `RESEND_API_KEY`; sin proveedor el link no sale y nadie puede definir su contraseña.
- [ ] Usuarios del personal con permisos por sección (migración `0018`: `user.staff_role` y `user.permissions`; aplicarla **antes** de desplegar el código que la usa). Dueño principal: Worker secret (o variable) `SUPER_OWNER_EMAIL` con el email del dueño, p. ej. `wrangler secret put SUPER_OWNER_EMAIL --name opsyn-dely`. Es el único que crea dueños y edita a otros dueños, y nadie lo bloquea ni lo degrada. Sin la variable, ningún dueño puede editar a otro dueño ni crear dueños (cada uno solo cambia su nombre y su contraseña y gestiona gerentes y cajeros) y la app deja una advertencia en el log. El email tiene que ser el de un usuario que ya sea dueño.
- [ ] Repartidores con PIN de 4 dígitos reseteados (vencen el 1/1/2027).
- [ ] Para `DATA_BACKEND="d1"` en whatsapp-bot: Worker secrets `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` y `WHATSAPP_ACCESS_TOKEN` (en d1 no se leen de Supabase).
- [ ] `npm run typecheck` en `workers/whatsapp-bot` y `workers/fudo-gateway`, CI verde.

## 1. Copia completa (idempotente)

Desde una máquina del equipo, nunca en el repo ni en una carpeta sincronizada. La salida queda en `%LOCALAPPDATA%\deli-gastro-d1-out` y **trae datos personales y `pin_hash`: borrarla al terminar**.

```bash
# Usuarios: primero en modo prueba (solo lectura; conteo por rol, emails enmascarados)
SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… node scripts/copiar-usuarios-d1.mjs
# Datos de la app (solo tablas de la app; nunca recetas ni integration_secrets)
SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… node scripts/migrar-datos-d1.mjs
```

Aplicar (con OK del usuario), siempre primero en local:

```bash
npx wrangler d1 execute deli-gastro --local  --file <out>/datos.sql
npx wrangler d1 execute deli-gastro --local  --file <out>/verificar.sql
npx wrangler d1 execute deli-gastro --remote --file <out>/datos.sql
npx wrangler d1 execute deli-gastro --remote --file <out>/verificar.sql
```

`verificar.sql` tiene que dar: conteos por tabla `ok = 1`, sumas (`suma:orders.total_cents`, `suma:order_items.unit_price_cents`, `suma:payment_intents.total_cents`, `suma:products.price_cents`, `suma:points_ledger.delta`, `suma:clients.total_points`, …) `ok = 1`, `foreign_key_check` vacío, sin saldos negativos, sin saldos distintos del historial y `cuentas_con_password = 0`. Re-correr la copia actualiza (upsert), no duplica. `verificar-usuarios.sql` controla roles, fichas sin usuario y repartidores con otro rol.

## 2. `supabase` → `dual`

1. Copia completa (paso 1) inmediatamente antes.
2. `DATA_BACKEND="dual"` en la app y los dos Workers; desplegar.
3. Observar al menos **7 días**: logs `[d1-shadow]` (`shadow_diff`, `shadow_error`) y `[d1-mirror]` (`mirror_error`). Criterio de "shadow OK": 0 diferencias no explicadas durante 72 h seguidas, y `verificar.sql` OK contra una copia nueva.
4. Si aparecen diferencias: corregir, re-correr la copia (idempotente) y reiniciar la ventana.

## 3. `dual` → `d1` (con Supabase vivo)

1. Ventana de bajo tráfico (mañana). Avisar al local.
2. Congelar escrituras 5 min (modo pausa en `/admin/configuracion`), copia completa y `verificar.sql` OK.
3. `DATA_BACKEND="d1"` en la app y en los Workers; desplegar.
4. Re-login de todos (decisión del usuario: opción A, sin puente). Admin, staff y clientes con contraseña entran con "olvidé mi contraseña"; repartidores con su PIN.
5. Prueba de humo: login admin, pedido de punta a punta (cliente → cocina → repartidor → entrega → puntos), pago de Mercado Pago de prueba, WhatsApp entrante, sync de Fudo, mapa y reportes del día (hora argentina).

## Rollback

> **Supabase se retiró** (PR `chore/retirar-supabase`): el código ya no tiene modo `supabase`, `dual` ni espejo, y `DATA_BACKEND` dejó de existir. **Ya no hay vuelta a Supabase.**

- El rollback de datos es **D1 Time Travel** (30 días): `npx wrangler d1 time-travel info deli-gastro` muestra el bookmark actual y `npx wrangler d1 time-travel restore deli-gastro --timestamp=<ISO>` (o `--bookmark=<id>`) devuelve la base a ese minuto. Anotar el bookmark antes de cualquier cambio riesgoso.
- El rollback de código es volver al deploy anterior del Worker (`npx wrangler rollback`, o re-desplegar el commit previo de `main`); no depende de la base.
- Lo que quedó de Supabase (migraciones viejas y el esquema) está en `docs/archivo/supabase/` solo como referencia histórica.

## Después del corte

- Borrar la carpeta de salida de los scripts.
- Quitar `COURIER_PIN_LEGACY_KEY` (verificación de PIN con la clave vieja) cuando todos los PIN estén re-firmados, y el código de PIN de 4 dígitos después del 1/1/2027.
- Rotar los secretos de Supabase que se usaron en la copia y dar de baja el proyecto.
