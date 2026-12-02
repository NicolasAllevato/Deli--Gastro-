// Trae al sistema las fotos del sitio (la-gambeta.com) para los productos vinculados que todavía no tienen una.
// Hace lo mismo que el botón «Traer fotos del sitio» (Configuración → Sitio web), pero desde la terminal y sin el
// límite de una sola petición: descarga cada foto del sitio (solo https, host del sitio, jpg/png/webp, ≤5 MB), la sube
// a NUESTRO bucket por el Worker `uploads` y guarda esa URL en products.image_url. NUNCA pisa una foto ya cargada
// (el UPDATE solo corre si image_url sigue vacío) y no toca productos sin vínculo.
//
//   node --env-file=.env.local scripts/traer-fotos-sitio.mjs                -> dry-run (por defecto): solo muestra qué haría
//   node --env-file=.env.local scripts/traer-fotos-sitio.mjs --aplicar      -> descarga, sube y escribe en D1
//   ... --limite=5                                                          -> prueba con pocos productos
//
// Idempotente: un producto con foto no se vuelve a procesar; la misma foto del sitio se sube una sola vez.
// Env: CLOUDFLARE_API_TOKEN (D1 Edit, cuenta Opsyn-La gambeta Dely; ver scripts/lib/d1-http.mjs), LA_GAMBETA_API_KEY,
//      y solo con --aplicar: UPLOADS_WORKER_URL y UPLOADS_WORKER_TOKEN. No imprime secretos.

import { createD1HttpDatabase, d1ConfigFromEnv } from "./lib/d1-http.mjs";
import { downloadSitePhoto, PhotoError, sitePhotoFor } from "../src/lib/gambeta/photos.ts";
import { getUploadsWorkerConfig, uploadViaWorker } from "../src/lib/storage/uploads-worker.ts";

const SITE_API = "https://www.la-gambeta.com/api/v1";

function parseArgs(argv) {
  const limitArg = argv.find((a) => a.startsWith("--limite="));
  const limit = limitArg ? Number(limitArg.slice("--limite=".length)) : null;
  if (limit !== null && (!Number.isInteger(limit) || limit <= 0)) throw new Error("--limite tiene que ser un entero positivo.");
  return { apply: argv.includes("--aplicar"), limit };
}

async function siteGet(path, key) {
  const res = await fetch(`${SITE_API}${path}`, {
    headers: { authorization: `Bearer ${key}`, accept: "application/json" },
    redirect: "manual",
    signal: AbortSignal.timeout(20_000),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok || !body?.success) throw new Error(`El sitio respondió ${res.status} en ${path}.`);
  return body.data;
}

async function main() {
  const { apply, limit } = parseArgs(process.argv.slice(2));
  const key = (process.env.LA_GAMBETA_API_KEY ?? "").trim();
  if (!key) throw new Error("Falta LA_GAMBETA_API_KEY.");
  const workerConfig = getUploadsWorkerConfig();
  if (apply && !workerConfig) throw new Error("Faltan UPLOADS_WORKER_URL y UPLOADS_WORKER_TOKEN (necesarios con --aplicar).");

  const db = createD1HttpDatabase(d1ConfigFromEnv());
  const [catalog, promotions] = await Promise.all([siteGet("/catalog?all=1", key), siteGet("/promotions?all=1", key)]);
  const { results: rows } = await db
    .prepare(
      `SELECT p.id AS id, p.name AS name, l.kind AS kind, l.site_id AS site_id
         FROM site_links l JOIN products p ON p.id = l.app_product_id
        WHERE TRIM(COALESCE(p.image_url, '')) = ''
        ORDER BY p.name`,
    )
    .all();
  const todo = limit ? rows.slice(0, limit) : rows;
  console.log(`Productos vinculados sin foto: ${rows.length}${limit ? ` (se procesan ${todo.length})` : ""}. Modo: ${apply ? "APLICAR" : "dry-run"}.`);

  const uploadedBySource = new Map();
  let copied = 0;
  let skipped = 0;
  let failed = 0;
  for (const row of todo) {
    const source = sitePhotoFor({ kind: row.kind, siteId: row.site_id }, catalog, promotions);
    if (!source) {
      skipped++;
      console.log(`- ${row.name}: el producto del sitio no tiene foto`);
      continue;
    }
    if (!apply) {
      copied++;
      console.log(`- ${row.name}: traería la foto del sitio`);
      continue;
    }
    try {
      let url = uploadedBySource.get(source);
      if (!url) {
        const photo = await downloadSitePhoto(source);
        url = await uploadViaWorker(workerConfig, photo.bytes, photo.contentType);
        uploadedBySource.set(source, url);
      }
      // Solo escribe si el producto sigue sin foto: nunca pisa una cargada entre la lectura y la escritura.
      const r = await db.prepare("UPDATE products SET image_url = ? WHERE id = ? AND TRIM(COALESCE(image_url, '')) = ''").bind(url, row.id).run();
      if (r.meta.changes === 1) {
        await db.prepare("UPDATE site_links SET pushed_image_url = ? WHERE app_product_id = ?").bind(url, row.id).run();
        copied++;
        console.log(`- ${row.name}: foto guardada`);
      } else {
        skipped++;
        console.log(`- ${row.name}: ya tenía foto`);
      }
    } catch (e) {
      failed++;
      console.error(`- ${row.name}: error ${e instanceof PhotoError ? e.message : e instanceof Error ? e.message : String(e)}`);
    }
  }
  console.log(`Listo. ${apply ? "Copiadas" : "A copiar"}: ${copied}. Salteadas: ${skipped}. Con error: ${failed}.`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
