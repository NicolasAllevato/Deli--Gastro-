// Completa el descuento de las ventas de Fudo ya importadas (y, si se pide, reemplaza las líneas de algunas ventas).
// NO escribe en D1: lee de Fudo y deja un archivo .sql para correr aparte con wrangler.
//
//   node --env-file=.env.local scripts/backfill-fudo-descuentos.mjs --desde=2026-11-01 --hasta=2026-12-18 --salida=descuentos.sql
//   ... --ventas=123,456   -> además genera el reemplazo de líneas e items_desc de esas ventas (con respaldo previo en
//                             la tabla order_items_respaldo_detalle). Con esta opción lee de D1 (solo SELECT) el mapeo
//                             fudo_product_map, para nombrar las líneas igual que el Worker: pide CLOUDFLARE_API_TOKEN.
//
// El .sql solo actualiza pedidos channel = 'fudo' cuya columna discount_cents siga en 0. Requiere la migración 0050.
// Env: FUDO_API_KEY, FUDO_API_SECRET; FUDO_AUTH_URL y FUDO_PUBLIC_API_URL son opcionales (por defecto, las de wrangler.toml).
// Imprime solo cantidades e importes: nunca datos de clientes.

import { writeFileSync } from "node:fs";
import { parseFudoCategories, parseFudoProducts } from "../workers/fudo-gateway/src/catalog.ts";
import { parseFudoDiscounts } from "../workers/fudo-gateway/src/discounts.ts";
import { buildCatalogIndex, buildSaleLines, saleItemsDesc } from "../workers/fudo-gateway/src/sale-lines.ts";
import { parseFudoItem, parseFudoSales, uniqueSalesById } from "../workers/fudo-gateway/src/sales.ts";
import { buildBackfillSql, saleDiscountRows } from "./lib/descuentos-sql.mjs";

const SALE_TYPES = ["DELIVERY", "TAKEAWAY"];
const PAGE_SIZE = 100;
const MAX_PAGES = 200;
const INCLUDE = "items,discounts.discountTemplate";
const DEFAULT_AUTH_URL = "https://auth.fu.do/api";
const DEFAULT_PUBLIC_API_URL = "https://api.fu.do/v1alpha1";

function parseArgs(argv) {
  const value = (name) => argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
  const day = (name) => {
    const v = value(name);
    if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) throw new Error(`--${name} tiene que ser una fecha AAAA-MM-DD.`);
    return v;
  };
  const from = day("desde");
  const to = day("hasta");
  if (to < from) throw new Error("--hasta no puede ser anterior a --desde.");
  const out = value("salida");
  if (!out) throw new Error("Falta --salida=<archivo .sql>.");
  const rawSales = value("ventas");
  const ids = rawSales ? rawSales.split(",").map((s) => Number(s.trim())) : [];
  if (ids.some((n) => !Number.isInteger(n) || n <= 0)) throw new Error("--ventas tiene que ser una lista de ids numéricos separados por coma.");
  return { from, to, out, ids };
}

function need(name) {
  const v = (process.env[name] ?? "").trim();
  if (!v) throw new Error(`Falta la variable de entorno ${name}.`);
  return v;
}

/** Cliente mínimo de la API pública de Fudo (fudo.ts no corre sin compilar). */
function createFudo() {
  const authUrl = (process.env.FUDO_AUTH_URL ?? "").trim() || DEFAULT_AUTH_URL;
  const baseUrl = ((process.env.FUDO_PUBLIC_API_URL ?? "").trim() || DEFAULT_PUBLIC_API_URL).replace(/\/$/, "");
  const credentials = { apiKey: need("FUDO_API_KEY"), apiSecret: need("FUDO_API_SECRET") };
  let token = null;
  const auth = async () => {
    const res = await fetch(authUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(credentials) });
    if (!res.ok) throw new Error(`Fudo auth → ${res.status}`);
    token = (await res.json()).token;
    if (!token) throw new Error("Fudo auth no devolvió token");
  };
  const get = async (path) => {
    if (!token) await auth();
    const send = () => fetch(`${baseUrl}/${path}`, { headers: { authorization: `Bearer ${token}`, accept: "application/json" } });
    let res = await send();
    if (res.status === 401) {
      await auth();
      res = await send();
    }
    if (!res.ok) throw new Error(`Fudo ${path.split("?")[0]} → ${res.status}`);
    return res.json();
  };
  const list = async (resource, query = "") => {
    const data = [];
    const included = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const body = await get(`${resource}?${query ? `${query}&` : ""}page[size]=${PAGE_SIZE}&page[number]=${page}`);
      data.push(...body.data);
      included.push(...(body.included ?? []));
      if (body.data.length < PAGE_SIZE) return { data, included };
    }
    throw new Error(`Fudo ${resource}: listado incompleto`);
  };
  return { get, list };
}

const itemsOf = (included) => new Map(included.filter((e) => e?.type === "Item").map(parseFudoItem).filter(Boolean).map((i) => [i.id, i]));

/** Ventas del rango (por tipo de venta) con sus ítems y descuentos. */
async function readRange(fudo, from, to) {
  const sales = [];
  const itemsById = new Map();
  const discountsById = new Map();
  for (const type of SALE_TYPES) {
    const query = `filter[createdAt]=and(gte.${from}T00:00:00,lte.${to}T23:59:59)&sort=-createdAt&filter[saleType]=eq.${type}&include=${INCLUDE}`;
    const page = await fudo.list("sales", query);
    sales.push(...parseFudoSales(page));
    for (const [id, item] of itemsOf(page.included)) itemsById.set(id, item);
    for (const [id, d] of parseFudoDiscounts(page.included)) discountsById.set(id, d);
  }
  return { sales: uniqueSalesById(sales), itemsById, discountsById };
}

/** Líneas nuevas de las ventas pedidas, armadas como las arma el Worker. */
async function readLineReplacements(fudo, ids, mapped) {
  const [products, categories] = await Promise.all([fudo.list("products"), fudo.list("product-categories")]);
  const catalog = buildCatalogIndex(parseFudoProducts(products), parseFudoCategories(categories));
  const out = [];
  let skipped = 0;
  for (const id of ids) {
    const body = await fudo.get(`sales/${id}?include=${INCLUDE}`);
    const [sale] = parseFudoSales({ data: [body.data] });
    const byId = itemsOf(body.included ?? []);
    const items = sale?.itemIds.map((i) => byId.get(i)) ?? [];
    // Sin ítems o con ítems que faltan: no se reemplaza nada con datos parciales.
    if (!sale || sale.saleState === "CANCELED" || items.length === 0 || items.some((i) => !i)) {
      skipped++;
      continue;
    }
    const lines = buildSaleLines(items, mapped, catalog);
    out.push({ fudoOrderId: id, lines, itemsDesc: lines.length ? saleItemsDesc(lines) : `Venta Fudo #${id}` });
  }
  return { replacements: out, skipped };
}

async function loadProductMap() {
  const { createD1Rest } = await import("./lib/d1-http.mjs");
  const rows = await createD1Rest()("fudo_product_map?select=fudo_product_id,product_id,products(name)");
  return new Map(rows.map((m) => [m.fudo_product_id, { id: m.product_id, name: m.products?.name ?? `Producto Fudo #${m.fudo_product_id}` }]));
}

const money = (n) => `$${Math.round(n).toLocaleString("es-AR")}`;

async function main() {
  const { from, to, out, ids } = parseArgs(process.argv.slice(2));
  const fudo = createFudo();
  const { sales, itemsById, discountsById } = await readRange(fudo, from, to);
  const { rows, skipped } = saleDiscountRows(sales, itemsById, discountsById);
  const total = rows.reduce((sum, r) => sum + r.discount, 0);
  console.log(`Ventas leídas: ${sales.length}. Con descuento: ${rows.length} (${money(total)} en total). Omitidas por datos incompletos: ${skipped}.`);

  let replacements = [];
  if (ids.length) {
    const result = await readLineReplacements(fudo, ids, await loadProductMap());
    replacements = result.replacements;
    console.log(`Reemplazos de líneas: ${replacements.length} de ${ids.length} ventas pedidas (${result.skipped} omitidas).`);
  }

  writeFileSync(out, buildBackfillSql({ discountRows: rows, lineReplacements: replacements, generatedAt: new Date().toISOString() }), "utf8");
  console.log(`Archivo escrito: ${out}. No se tocó ninguna base: correrlo aparte con wrangler d1 execute.`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
