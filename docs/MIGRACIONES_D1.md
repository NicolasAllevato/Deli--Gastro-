# Migraciones de D1, purga y registro de crons

Base: D1 `deli-gastro` (cuenta Opsyn-La gambeta Dely, `e7351dd776e005da826ba6f2a5aae4c1`). Todos los comandos
llevan `CLOUDFLARE_ACCOUNT_ID=e7351dd776e005da826ba6f2a5aae4c1` y `unset CLOUDFLARE_API_TOKEN` (login OAuth de wrangler).

## Registro de migraciones (`wrangler d1 migrations apply`)

Hasta la 0033 las migraciones se aplicaron a mano con `execute --file`, sin tabla de control. Desde la 0035 existe
`d1_migrations` (el mismo esquema que crea wrangler: `id`, `name` UNIQUE, `applied_at`) y el `wrangler.jsonc` de la app
apunta `migrations_dir` a `d1/migrations`. `0001_inicial.sql` sigue en `d1/schema/` (no se mueve: lo leen el simulador,
los tests y `scripts/archivo/migrar-datos-d1.mjs`); se registra por nombre y wrangler no la necesita en el directorio.

### Primera vez (UNA sola vez, a mano, en este orden)

1. `npx wrangler d1 execute deli-gastro --remote --config wrangler.jsonc --file d1/migrations/0034_cron_runs.sql`
2. `npx wrangler d1 execute deli-gastro --remote --config wrangler.jsonc --file d1/migrations/0035_registro_migraciones.sql`

La 0035 crea `d1_migrations` y anota 0001–0035 con `INSERT OR IGNORE`. **No correr `migrations apply` antes de la 0035**:
wrangler vería la tabla vacía e intentaría re-aplicar 0002–0033 (varias no son idempotentes).

### Migraciones nuevas (desde la 0036)

1. Crear `d1/migrations/00NN_nombre.sql` (número correlativo, SQL idempotente cuando se pueda).
2. Probarla local: `npm test` aplica todas las migraciones sobre SQLite (`tests/helpers/sqlite-d1.ts`).
3. Ver pendientes: `npx wrangler d1 migrations list deli-gastro --remote --config wrangler.jsonc`.
4. Aplicar (con OK del dueño): `npx wrangler d1 migrations apply deli-gastro --remote --config wrangler.jsonc`.
   Wrangler aplica solo las no registradas, en orden, y las anota.

Los Workers de `workers/` usan el mismo binding pero no declaran `migrations_dir`: las migraciones se corren siempre
con el `--config wrangler.jsonc` de la app.

## Purga automática

El Worker `finanzas-sync` tiene un segundo cron diario (`30 7 * * *` UTC = 04:30 AR; `src/purge.ts`) que borra:

| Tabla | Regla |
|---|---|
| `fudo_sync_runs` | `ok = 1` con más de 14 días; cualquiera con más de 90 días |
| `site_publish_runs`, `wa_turn_replies` | más de 14 días |
| `bot_nonces` | vencidos (`expires_at` en segundos epoch) |
| `live_versions` | `order:<id>` de pedidos inexistentes, o Finalizados/Cancelados sin cambios hace más de 30 días |
| `cron_runs` | `ok = 1` con más de 30 días; cualquiera con más de 90 días |
| `session` (Better Auth) | `expiresAt` (texto ISO UTC) ya vencido |

Cada paso es independiente (uno que falla no frena a los demás) y el resultado queda en `cron_runs` (job `purga`).
Además, el cron de publicación al sitio (cada 15 min) ya no deja fila en `site_publish_runs` cuando no hubo nada que
publicar (ni errores ni pendientes). Desplegar con `wrangler deploy --config <ruta absoluta>/workers/finanzas-sync/wrangler.toml`
(comprobar `Uploaded finanzas-sync`).

## Registro de corridas (`cron_runs`, migración 0034)

Tabla genérica (`worker`, `job`, `ran_at`, `ok`, `processed`, `detail`, `error`) en vez de reutilizar `fudo_sync_runs`:
esa tiene columnas de catálogo y un CHECK sobre `kind` que obligaría a reconstruir la tabla. Jobs registrados:

- `encuestas-cron`: `encuestas` (procesadas = encuestas enviadas), `resumen-diario`, `sitio-publish`; ante error guarda el
  mensaje y `detail = {"status": <HTTP>}`. El Worker necesita el binding `DB` (ya en su `wrangler.toml`).
- `finanzas-sync`: `reporte-diario` (procesadas = días recalculados) y `purga`.

Registrar es de mejor esfuerzo: si la tabla no existe todavía el job sigue y solo se loguea. **Aplicar la 0034 antes de
desplegar los Workers**. El estado se ve en `/admin/fudo` («Tareas automáticas») y por `GET /api/admin/cron-runs`.

`finanzas-sync` recalcula cada hora desde el día de la última corrida OK (mínimo ayer, tope 31 días) hasta hoy: una
caída de varios días se recupera sola en la próxima corrida (upsert por fecha, idempotente).
