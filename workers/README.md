# Cloudflare Workers — Deli-Gastro

Todo vive en la cuenta Cloudflare `e7351dd776e005da826ba6f2a5aae4c1` (zona `la-gambeta.com`). La app (Next.js con OpenNext) es el Worker `opsyn-dely`; estos Workers corren aparte y comparten la base D1 `deli-gastro`.

## Workers vigentes

| Carpeta | Worker | Qué hace |
|---|---|---|
| `whatsapp-bot/` | `whatsapp-bot` | Bot de WhatsApp: recibe los webhooks de Meta y OpenWA (`bot.la-gambeta.com`), agrupa mensajes, clasifica, responde y toma pedidos por la app (`/api/internal/bot/*`). Cron nocturno de aprendizaje. |
| `fudo-gateway/` | `fudo-gateway` | Pasarela con Fudo: manda pedidos, recibe webhooks, sincroniza catálogo y ventas. Ver `docs/FUDO_INTEGRACION.md`. |
| `pedidos-webhook/` | `pedidos-webhook` | Recibe eventos de pedidos firmados (HMAC, anti-replay) y los guarda en D1. |
| `finanzas-sync/` | `finanzas-sync` | Cron: reporte diario de finanzas y purga de datos. |
| `encuestas-cron/` | `encuestas-cron` | Cron cada 15 minutos que llama a los endpoints de cron de la app (encuestas, resumen diario y publicación al sitio) con `CRON_SECRET`. |
| `uploads/` | `uploads` | Sube imágenes al bucket R2 `deli-gastro-productos`; solo lo llama la app por service binding. |

`dispatcher/` y `chatbot/` (reemplazos de los webhooks de n8n, sin uso) se borraron del repo; si siguen desplegados en Cloudflare (`deli-gastro-dispatcher`, `deli-gastro-chatbot`), hay que eliminarlos desde el panel.

## Desplegar

- La app: `bash scripts/cf-deploy.sh` (o el flujo de GitHub Actions en `main`).
- Un Worker de esta carpeta: `wrangler deploy --config <ruta absoluta>/workers/<carpeta>/wrangler.toml` y comprobar el nombre en `Uploaded <worker>`. Sin `--config` wrangler usa la configuración de la app y pisaría `opsyn-dely`.
- Secrets: `wrangler secret put <NOMBRE> --name <worker>`. Cada `wrangler.toml` lista los que necesita; nunca van en el repo.
- Antes de desplegar, confirmar que el `account_id` del `wrangler.toml` sea el de arriba.

## Desarrollo local

```bash
cd workers/<carpeta>
npx wrangler dev
```

Los secrets locales van en `workers/<carpeta>/.dev.vars` (no se commitea). Los tests de los Workers viven en `tests/` de la raíz (algunos también en la carpeta del Worker) y corren con `npm test`.
