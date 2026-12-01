// Completa la ubicación de los pedidos de delivery viejos de Fudo: copia la dirección de `clients.address`
// y geocodifica (Georef CABA y provincia, luego Nominatim) a 1 pedido por segundo.
// Lee y escribe en D1 (base `deli-gastro`, cuenta Opsyn-La gambeta Dely) por la API HTTP de Cloudflare; no usa Supabase.
// Requiere CLOUDFLARE_API_TOKEN con permiso D1 Edit (ver scripts/lib/d1-http.mjs).
//
//   node --env-file=.env.local scripts/geocodificar-historico.mjs                 -> dry-run: solo cuenta, no escribe ni llama a Nominatim
//   node --env-file=.env.local scripts/geocodificar-historico.mjs --aplicar       -> escribe en D1 (producción)
//   ... --aplicar --limite=20                                                     -> prueba con pocos pedidos
//
// No imprime direcciones ni nombres, solo cantidades.

import { runGeocodeBackfill } from "../src/lib/geocode-backfill.ts";
import { GEOCODE_MAX_ATTEMPTS } from "../src/lib/geocode-match.ts";
import { defaultSearch } from "../workers/fudo-gateway/src/geocode.ts";
import { RESTAURANT_LOCATION } from "../src/lib/restaurant.ts";
import { createD1Rest } from "./lib/d1-http.mjs";

const PAGE = 1000;
const ID_BATCH = 100;

function parseArgs(argv) {
  const limitArg = argv.find((a) => a.startsWith("--limite="));
  const limit = limitArg ? Number(limitArg.slice("--limite=".length)) : null;
  if (limit !== null && (!Number.isInteger(limit) || limit <= 0)) throw new Error("--limite tiene que ser un entero positivo.");
  return { apply: argv.includes("--aplicar"), limit };
}

async function loadOrders(rest) {
  const select = "id,client_id,delivery_address,fudo_source,geocode_attempts";
  const filter = "channel=eq.fudo&fudo_sale_type=eq.DELIVERY&status=eq.Finalizados&delivery_lat=is.null&delivered_lat=is.null";
  const all = [];
  for (let offset = 0; ; offset += PAGE) {
    const rows = await rest(`orders?${filter}&select=${select}&order=id.asc&limit=${PAGE}&offset=${offset}`);
    all.push(...rows);
    if (rows.length < PAGE) return all;
  }
}

async function loadClientAddresses(rest, ids) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += ID_BATCH) {
    const rows = await rest(`clients?id=in.(${ids.slice(i, i + ID_BATCH).join(",")})&select=id,address`);
    for (const c of rows) if (c.address) out.set(c.id, c.address);
  }
  return out;
}

async function loadLocal(rest) {
  const rows = await rest("global_config?key=in.(local_lat,local_lng)&select=key,value");
  const read = (key, fallback) => {
    const value = Number(rows.find((r) => r.key === key)?.value);
    return Number.isFinite(value) ? value : fallback;
  };
  return { lat: read("local_lat", RESTAURANT_LOCATION.lat), lng: read("local_lng", RESTAURANT_LOCATION.lng) };
}

async function main() {
  const { apply, limit } = parseArgs(process.argv.slice(2));
  const rest = createD1Rest();
  const near = await loadLocal(rest);
  const summary = await runGeocodeBackfill(
    {
      loadOrders: () => loadOrders(rest),
      loadClientAddresses: (ids) => loadClientAddresses(rest, ids),
      patchOrder: (id, patch, onlyIfNoAddress) =>
        rest(`orders?id=eq.${id}${onlyIfNoAddress ? "&delivery_address=is.null" : "&delivery_lat=is.null"}`, { method: "PATCH", body: JSON.stringify(patch) }),
      search: defaultSearch(near),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    },
    { apply, limit, near },
  );

  process.stdout.write(`${apply ? "APLICADO" : "DRY-RUN (no se escribió nada; usar --aplicar)"}\n`);
  process.stdout.write(`Tope de intentos por pedido: ${GEOCODE_MAX_ATTEMPTS}\n${JSON.stringify(summary, null, 2)}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
