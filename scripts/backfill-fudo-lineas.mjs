// Re-deriva nombres y líneas de los pedidos de Fudo ya guardados con "Producto Fudo #<id>" (productos sin
// mapear, genéricos de PedidosYa/Rappi y opciones de combos) y arma las líneas de los pedidos de Fudo que
// quedaron SIN ninguna order_item (la venta entró vacía y se completó después en Fudo). Lee cada venta de la API pública de Fudo
// (`GET /sales/{id}?include=items`) y el catálogo (`GET /products`, `GET /product-categories`).
//
//   node --env-file=.env.local scripts/backfill-fudo-lineas.mjs                  -> dry-run (por defecto): solo muestra qué cambiaría
//   node --env-file=.env.local scripts/backfill-fudo-lineas.mjs --aplicar        -> escribe items_desc y order_items
//   ... --limite=5                                                               -> prueba con pocos pedidos
//   ... --verbose                                                                -> muestra el texto viejo y el nuevo de cada pedido
//
// Idempotente: un pedido cuyo items_desc ya coincide con el derivado no se toca, y un pedido ya corregido no
// vuelve a aparecer (el filtro busca "Producto Fudo #" o pedidos sin líneas; uno que sigue vacío en Fudo se reintenta). Con --aplicar reemplaza las order_items del pedido de forma
// segura (scripts/lib/replace-order-lines.mjs: inserta las nuevas y recién después borra las viejas por id) y antes
// guarda las filas viejas en un respaldo JSON local (la ruta se imprime al final; restaurable a mano).
// Si las columnas de Fudo de order_items no existen, escribe las líneas sin ellas y lo avisa.
// Lee y escribe en D1 (base `deli-gastro`, cuenta Opsyn-La gambeta Dely) por la API HTTP de Cloudflare; no usa Supabase.
// Env: CLOUDFLARE_API_TOKEN (permiso D1 Edit; ver scripts/lib/d1-http.mjs), FUDO_AUTH_URL,
//      FUDO_PUBLIC_API_URL, FUDO_API_KEY, FUDO_API_SECRET. No imprime secretos ni datos de clientes.

import { parseFudoCategories, parseFudoProducts } from "../workers/fudo-gateway/src/catalog.ts";
import { parseFudoItem, parseFudoSales } from "../workers/fudo-gateway/src/sales.ts";
import { appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { replaceOrderLines } from "./lib/replace-order-lines.mjs";
import { createD1Rest } from "./lib/d1-http.mjs";
import { buildCatalogIndex, buildSaleLines, saleItemsDesc } from "../workers/fudo-gateway/src/sale-lines.ts";

const PAGE = 1000;
const ID_BATCH = 80; // D1: in() admite hasta 90 valores
const FUDO_COLS = ["fudo_product_id", "fudo_comment", "fudo_options", "is_combo"];

function parseArgs(argv) {
  const limitArg = argv.find((a) => a.startsWith("--limite="));
  const limit = limitArg ? Number(limitArg.slice("--limite=".length)) : null;
  if (limit !== null && (!Number.isInteger(limit) || limit <= 0)) throw new Error("--limite tiene que ser un entero positivo.");
  return { apply: argv.includes("--aplicar"), limit, verbose: argv.includes("--verbose") };
}

function need(name) {
  const v = (process.env[name] ?? "").trim();
  if (!v) throw new Error(`Falta la variable de entorno ${name}.`);
  return v;
}

/** Cliente mínimo de la API pública de Fudo (fudo.ts usa sintaxis que node no puede ejecutar sin compilar). */
function createFudo(env) {
  let token = null;
  const auth = async () => {
    const res = await fetch(env.FUDO_AUTH_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ apiKey: env.FUDO_API_KEY, apiSecret: env.FUDO_API_SECRET }),
    });
    if (!res.ok) throw new Error(`Fudo auth → ${res.status}`);
    token = (await res.json()).token;
    if (!token) throw new Error("Fudo auth no devolvió token");
  };
  const get = async (path) => {
    if (!token) await auth();
    const send = () => fetch(`${env.FUDO_PUBLIC_API_URL}/${path}`, { headers: { authorization: `Bearer ${token}`, accept: "application/json" } });
    let res = await send();
    if (res.status === 401) {
      await auth();
      res = await send();
    }
    if (!res.ok) throw new Error(`Fudo ${path.split("?")[0]} → ${res.status}`);
    return res.json();
  };
  const list = async (resource) => {
    const data = [];
    for (let page = 1; page <= 60; page++) {
      const body = await get(`${resource}?page[size]=100&page[number]=${page}`);
      data.push(...body.data);
      if (body.data.length < 100) return { data };
    }
    throw new Error(`Fudo ${resource}: listado incompleto`);
  };
  return { get, list };
}

/**
 * Lee pedidos paginando por cursor estable (created_at, id) en vez de offset: si entra o cambia un pedido mientras
 * se lee, no se saltean ni se repiten filas. El borde usa `created_at <= último` y descarta los ids ya vistos
 * (los empates de created_at caen en la página siguiente sin perderse).
 */
async function pagedOrders(rest, filter, select) {
  const out = [];
  const seen = new Set();
  let cursor = null;
  for (;;) {
    const after = cursor ? `&created_at=lte.${encodeURIComponent(cursor)}` : "";
    const rows = await rest(`orders?${filter}${after}&select=${select},created_at&order=created_at.desc,id.desc&limit=${PAGE}`);
    const fresh = rows.filter((r) => !seen.has(r.id));
    for (const r of fresh) seen.add(r.id);
    out.push(...fresh);
    if (rows.length < PAGE) return out;
    if (fresh.length === 0) throw new Error("Paginación sin avance: demasiados pedidos con el mismo created_at.");
    cursor = rows[rows.length - 1].created_at;
  }
}

/** Pedidos de Fudo sin ninguna order_item (se pagina por pedidos y se consultan las líneas por lotes de ids). */
async function ordersWithoutItems(rest) {
  const all = [];
  all.push(...(await pagedOrders(rest, "channel=eq.fudo&fudo_order_id=not.is.null", "id,fudo_order_id,items_desc")));
  const withItems = new Set();
  for (let i = 0; i < all.length; i += ID_BATCH) {
    const ids = all.slice(i, i + ID_BATCH).map((o) => encodeURIComponent(o.id));
    const rows = await rest(`order_items?order_id=in.(${ids.join(",")})&select=order_id`);
    for (const r of rows) withItems.add(r.order_id);
  }
  return all.filter((o) => !withItems.has(o.id));
}

async function main() {
  const { apply, limit, verbose } = parseArgs(process.argv.slice(2));
  const rest = createD1Rest();
  const env = {
    FUDO_AUTH_URL: need("FUDO_AUTH_URL"),
    FUDO_PUBLIC_API_URL: need("FUDO_PUBLIC_API_URL").replace(/\/$/, ""),
    FUDO_API_KEY: need("FUDO_API_KEY"),
    FUDO_API_SECRET: need("FUDO_API_SECRET"),
  };
  const fudo = createFudo(env);

  const orders = await pagedOrders(rest, `channel=eq.fudo&fudo_order_id=not.is.null&items_desc=like.${encodeURIComponent("%Producto Fudo #%")}`, "id,fudo_order_id,items_desc");
  const emptyOrders = await ordersWithoutItems(rest);
  const withPlaceholder = new Set(orders.map((o) => o.id));
  const merged = [...orders, ...emptyOrders.filter((o) => !withPlaceholder.has(o.id))];
  const noItems = new Set(emptyOrders.map((o) => o.id));
  const todo = limit ? merged.slice(0, limit) : merged;
  console.log(`Pedidos con "Producto Fudo #": ${orders.length}. Pedidos sin líneas: ${emptyOrders.length}. Total ${merged.length}${limit ? ` (se procesan ${todo.length})` : ""}. Modo: ${apply ? "APLICAR" : "dry-run"}.`);
  if (todo.length === 0) return;

  const [products, categories, productMap] = await Promise.all([
    fudo.list("products"),
    fudo.list("product-categories"),
    rest("fudo_product_map?select=fudo_product_id,product_id,products(name)"),
  ]);
  const catalog = buildCatalogIndex(parseFudoProducts(products), parseFudoCategories(categories));
  const mapped = new Map(productMap.map((m) => [m.fudo_product_id, { id: m.product_id, name: m.products?.name ?? `Producto Fudo #${m.fudo_product_id}` }]));

  let hasFudoCols = true;
  try {
    await rest("order_items?select=fudo_product_id&limit=1");
  } catch {
    hasFudoCols = false;
    console.warn("Aviso: la migración 031 no está aplicada; las líneas se escriben sin fudo_product_id/fudo_comment/fudo_options/is_combo.");
  }

  const backupFile = join(tmpdir(), `backfill-fudo-lineas-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`);
  let changed = 0;
  let failed = 0;
  for (const order of todo) {
    try {
      const body = await fudo.get(`sales/${order.fudo_order_id}?include=items`);
      const [sale] = parseFudoSales({ data: [body.data] });
      if (!sale) throw new Error(`venta ${order.fudo_order_id} ilegible`);
      const byId = new Map((body.included ?? []).filter((e) => e?.type === "Item").map(parseFudoItem).filter(Boolean).map((i) => [i.id, i]));
      const items = sale.itemIds.map((id) => byId.get(id)).filter(Boolean);
      const lines = buildSaleLines(items, mapped, catalog);
      const desc = lines.length ? saleItemsDesc(lines) : order.items_desc;
      // Un pedido sin líneas se corrige aunque el texto ya coincida; si Fudo tampoco tiene ítems, no hay nada que hacer.
      if (lines.length === 0 || (desc === order.items_desc && !noItems.has(order.id))) continue;
      changed++;
      // El texto puede traer comentarios libres de PedidosYa/Rappi: solo con --verbose.
      console.log(verbose ? `- venta ${order.fudo_order_id}: "${order.items_desc}" → "${desc}"` : `- venta ${order.fudo_order_id}: ${lines.length} línea(s) a reescribir`);
      if (!apply) continue;
      const rows = lines.map((l) => {
        const row = { ...l, order_id: order.id };
        if (!hasFudoCols) for (const c of FUDO_COLS) delete row[c];
        return row;
      });
      // Inserta primero y borra después: si algo falla, el pedido nunca queda sin líneas.
      await replaceOrderLines(rest, order.id, rows, (previous) =>
        appendFileSync(backupFile, `${JSON.stringify({ order_id: order.id, items_desc: order.items_desc, order_items: previous })}
`),
      );
      // El filtro por items_desc viejo evita pisar un cambio hecho entre la lectura y la escritura.
      await rest(`orders?id=eq.${order.id}&channel=eq.fudo&items_desc=eq.${encodeURIComponent(order.items_desc)}`, {
        method: "PATCH",
        body: JSON.stringify({ items_desc: desc }),
      });
    } catch (e) {
      failed++;
      console.error(`- venta ${order.fudo_order_id}: error ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  console.log(`Listo. ${apply ? "Corregidos" : "A corregir"}: ${changed}. Con error: ${failed}.`);
  if (apply && changed > 0) console.log(`Respaldo de las líneas anteriores: ${backupFile}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
