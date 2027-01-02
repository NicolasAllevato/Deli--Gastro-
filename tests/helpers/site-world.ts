/**
 * Mundo de pruebas de punta a punta del pedido del sitio: base SQLite con los datos de producción (productos, vínculos, grupos, zonas),
 * los handlers REALES de bot-internal (quote y confirm) detrás del cliente firmado del Worker, y `processTurn` real.
 * El modelo es un doble que falla si alguien lo llama.
 */
import { mock } from "node:test";
import "./alias.ts";
import { createTestDb, actors } from "./sqlite-d1.ts";
import { executeD1Plan, type Plan } from "../../src/lib/data/plan-sql.ts";
import { FIXTURE_GROUPS, FIXTURE_LINKS, FIXTURE_PRODUCTS, FIXTURE_SITE_PRODUCTS, FIXTURE_SITE_PROMOS } from "./site-data.ts";
import type { SiteCatalog } from "../../workers/whatsapp-bot/src/orders/site-catalog.ts";

const { createFakeClient } = await import("../../src/lib/demo/fake-client.ts");
const { handleBot } = await import("../../src/lib/bot-internal/handlers.ts");
const { signBotRequest } = await import("../../src/lib/bot-internal/signature.ts");
const { d1BotRepo, d1InboundRepo } = await import("../../workers/whatsapp-bot/src/repo/d1.ts");
const { createOrdersClient } = await import("../../workers/whatsapp-bot/src/orders/client.ts");
const { processTurn } = await import("../../workers/whatsapp-bot/src/bot/turn.ts");

const SECRET = "secreto-de-prueba-de-al-menos-32-caracteres";
/** Sábado 26/12/2026, 20:00 en Buenos Aires: solo vale la promo del sábado. */
export const START = Date.UTC(2026, 11, 26, 23, 0, 0);
const LOCAL = { lat: -34.6037, lng: -58.3816 };
const KM = 1 / 111.19;
const fakeGateway = { createCheckout: async () => ({ preferenceId: "pref-1", url: "https://www.mercadopago.com.ar/checkout/v1/redirect?pref_id=pref-1" }) } as never;

/** Cuándo vale cada promo del día (0 = domingo … 6 = sábado), como la guarda el admin en `promos_programacion`. */
const PROMO_DAYS: Record<number, number> = { 92: 1, 90: 2, 91: 3, 93: 4, 94: 5, 95: 6, 96: 0 };

function seed(sqlite: ReturnType<typeof createTestDb>): void {
  const raw = sqlite.raw;
  const config = (key: string, value: unknown): void => void raw.prepare("INSERT OR REPLACE INTO global_config (key, value) VALUES (?, ?)").run(key, JSON.stringify(value));
  const categories: Record<string, string> = {};
  for (const name of ["Pizzas", "Empanadas", "Bebidas", "Promos", "Otros"]) {
    categories[name] = `cat-${name}`;
    raw.prepare("INSERT INTO categories (id, name) VALUES (?, ?)").run(categories[name], name);
  }
  const product = raw.prepare("INSERT INTO products (id, category_id, name, price_cents, is_active, fudo_id, source, show_in_portal, solo_retiro) VALUES (?, ?, ?, ?, ?, ?, 'fudo', 1, ?)");
  for (const p of FIXTURE_PRODUCTS) product.run(p.id, categories[p.category], p.name, p.price_cents, p.active ? 1 : 0, p.fudo_id, /^Porcion/.test(p.name) ? 1 : 0);
  const link = raw.prepare("INSERT INTO site_links (app_product_id, kind, site_id, site_variant_id) VALUES (?, ?, ?, ?)");
  for (const l of FIXTURE_LINKS) link.run(l.app_product_id, l.kind, l.site_id, l.site_variant_id);
  for (const g of FIXTURE_GROUPS.groups) raw.prepare("INSERT INTO fudo_modifier_groups (fudo_id, name, min_qty, max_qty) VALUES (?, ?, ?, ?)").run(g.fudo_id, g.name, g.min, g.max);
  for (const o of FIXTURE_GROUPS.options) raw.prepare("INSERT INTO fudo_modifier_options (fudo_id, group_fudo_id, product_fudo_id, name, price_cents, position, is_active) VALUES (?, ?, ?, ?, 0, ?, 1)").run(o.fudo_id, o.group_fudo_id, o.product_fudo_id, o.name, o.position);
  for (const pg of FIXTURE_GROUPS.productGroups) raw.prepare("INSERT INTO fudo_product_groups (product_fudo_id, group_fudo_id) VALUES (?, ?)").run(pg.product_fudo_id, pg.group_fudo_id);

  config("agente_activo", true);
  config("horario_apertura", "00:00");
  config("horario_cierre", "23:59");
  config("negocio_nombre", "La Gambeta");
  config("bot_orders_enabled", true);
  config("bot_portal_recordatorio_horas", 0);
  config("local_lat", LOCAL.lat);
  config("local_lng", LOCAL.lng);
  config("radio_delivery_km", 8);
  const schedule: Record<string, unknown> = {};
  for (const p of FIXTURE_PRODUCTS) {
    const day = PROMO_DAYS[p.fudo_id];
    if (p.kind === "promotion" && p.active && day !== undefined) schedule[p.id] = { activa: true, dias: [day], desde: null, hasta: null, portal: true, bot: true };
  }
  config("promos_programacion", schedule);
  const zone = raw.prepare("INSERT INTO delivery_zones (id, name, shape, fee_cents, min_order_cents, sort_order, is_active) VALUES (?, ?, ?, ?, 0, ?, 1)");
  zone.run("z1", "Hasta 5 km", JSON.stringify({ type: "circle", lat: LOCAL.lat, lng: LOCAL.lng, radius_km: 5 }), 0, 0);
  zone.run("z2", "Hasta 8 km", JSON.stringify({ type: "circle", lat: LOCAL.lat, lng: LOCAL.lng, radius_km: 8 }), 250000, 1);
}

/** Dónde queda cada dirección de prueba (el geocoder real no se usa): cerca, a 6,5 km, a 12 km y sin ubicar. */
function geocode(address: string): { label: string; lat: number; lng: number }[] {
  // Como el buscador real: un piso o depto suelto («, 8 A») o una calle inexistente no dan ningún resultado.
  if (/(?:,\s*|\d{3,5}\s+)(?:\d{1,2}\s*°?\s*[a-z]?|pb)\s*(?:,|$)/i.test(address) || /inexistente/i.test(address)) return [];
  const repeated = /repetida|piedras/i.test(address) && !/barracas/i.test(address);
  const [street, number] = [address.match(/\d{1,2} de [a-z]+|[A-Za-zÁÉÍÓÚáéíóúñ]+/i)?.[0] ?? "Calle", address.replace(/\d{1,2} de /, "").split(",")[0]!.match(/\d{2,5}/g)?.at(-1) ?? ""];
  const km = /lejana/i.test(address) ? 6.5 : /remota/i.test(address) ? 12 : 0.4;
  const near = { label: `${number}, ${street}, Palermo, CABA`, lat: LOCAL.lat + km * KM, lng: LOCAL.lng };
  const otherTown = { label: `${number}, ${street}, Lanús, Buenos Aires`, lat: LOCAL.lat - 14 * KM, lng: LOCAL.lng };
  return number ? [near, ...(repeated ? [otherTown] : [])] : [];
}

export interface WorldOptions {
  /** Hora de arranque (ms); por defecto el sábado a las 20:00 de Buenos Aires. */
  start?: number;
  /** Hace fallar la llamada número `n` (desde 1) a `op` de ese teléfono con un error transitorio de la app. */
  failApp?: (phone: string, op: string, n: number) => boolean;
  catalog?: SiteCatalog | null;
}

export function createWorld(options: WorldOptions = {}) {
  /** Teléfonos a los que la app les falla al cotizar: una sola vez o siempre. */
  const failures = new Map<string, "once" | "always">();
  const sqlite = createTestDb();
  seed(sqlite);
  let clock = options.start ?? START;
  // El servidor decide los días de las promos con la hora real: se congela para que la prueba no dependa del día en que corre.
  mock.timers.reset();
  mock.timers.enable({ apis: ["Date"], now: clock });
  const tick = (): number => {
    clock += 1000;
    mock.timers.setTime(clock);
    return clock;
  };
  const iso = (ms: number): string => new Date(ms).toISOString();
  const db = createFakeClient({
    execute: async (plan) => executeD1Plan(sqlite, actors.system, plan as unknown as Plan),
    getUser: async () => null,
    signIn: async () => ({ error: { message: "no" } }),
    signOut: async () => {},
  }) as never;

  const phoneOfConversation = new Map<string, string>();
  const appCalls = new Map<string, number>();
  const handlerDeps = { db, secrets: { current: SECRET, previous: "" }, now: () => new Date(clock), rateLimit: async () => true, geocode: async (address: string) => geocode(address), gateway: () => fakeGateway, log: () => undefined } as never;

  const fetchImpl = (async (input: string | URL, init: RequestInit) => {
    const path = new URL(String(input)).pathname;
    const op = path.split("/").pop()!;
    const rawBody = String(init.body);
    const phone = phoneOfConversation.get((JSON.parse(rawBody) as { conversationId: string }).conversationId) ?? "?";
    const n = (appCalls.get(`${phone}:${op}`) ?? 0) + 1;
    appCalls.set(`${phone}:${op}`, n);
    const failing = failures.get(phone);
    if (options.failApp?.(phone, op, n) || (op === "quote" && (failing === "always" || (failing === "once" && n === 1)))) return new Response(JSON.stringify({ ok: false, code: "unavailable", error: "caído" }), { status: 503 });
    const headers = new Headers(init.headers);
    const result = await handleBot(op as never, { method: "POST", path, headers: { get: (name: string) => headers.get(name) }, rawBody, ip: "1.2.3.4" }, handlerDeps);
    return new Response(JSON.stringify(result.body), { status: result.status });
  }) as unknown as typeof fetch;
  void signBotRequest;

  const orders = createOrdersClient({ baseUrl: "http://app.test", secret: SECRET, fetchImpl, now: () => clock, sleep: async () => {} });
  const baseRepo = d1BotRepo(sqlite);
  const inbound = d1InboundRepo(sqlite);
  const stamp = (wamid: string): void => void sqlite.raw.prepare("UPDATE wa_messages SET created_at = ? WHERE wamid = ?").run(iso(tick()), wamid);
  const repo = { ...baseRepo, saveOutbound: async (c: string, w: string, b: string) => { await baseRepo.saveOutbound(c, w, b); stamp(w); } };

  const sent = new Map<string, string[]>();
  const state = { modelCalls: 0, wamids: 0, outs: 0 };
  /** Teléfonos de los escenarios que SÍ pasan por el modelo (un pedido hablado, pedir una persona): ahí responde un doble tranquilo. */
  const modelIntent = new Map<string, string>();
  const calm = (intent: string) => async (_model: string, input: Record<string, unknown>) => ("response_format" in input ? { response: JSON.stringify({ intent, confidence: 0.95 }) } : { response: "Dale 😊" });
  const run = async (): Promise<never> => {
    state.modelCalls++;
    throw new Error("El modelo no se puede llamar en el camino del pedido del sitio");
  };
  const deps = {
    repo, run, transcribe: async () => null, orders, appUrl: "https://app.test",
    siteCatalog: async () => options.catalog ?? null,
    now: () => new Date(clock),
    send: async (phone: string, text: string) => {
      (sent.get(phone) ?? sent.set(phone, []).get(phone)!).push(text);
      return `out-${++state.outs}`;
    },
    log: () => undefined,
  };

  /** El cliente escribe: se guarda el mensaje (como la entrada del bot) y se procesa el turno. Devuelve lo que contestó el bot. */
  async function sayBatch(phone: string, texts: string[]): Promise<{ replies: string[]; outcome: string }> {
    const conversation = await inbound.upsertConversation(phone, null);
    phoneOfConversation.set(conversation.id, phone);
    const wamids: string[] = [];
    for (const body of texts) {
      const wamid = `in-${++state.wamids}`;
      await inbound.saveInbound(conversation.id, { wamid, type: "text", body });
      stamp(wamid);
      wamids.push(wamid);
    }
    const before = sent.get(phone)?.length ?? 0;
    const intent = modelIntent.get(phone);
    const mine = intent ? { ...deps, run: calm(intent) } : deps;
    const outcome = await processTurn({ phone, text: texts.join("\n"), wamids, audios: [], receivedAt: clock }, mine as never);
    return { replies: (sent.get(phone) ?? []).slice(before), outcome };
  }
  const say = (phone: string, text: string) => sayBatch(phone, [text]);

  const one = <T>(sql: string, ...params: (string | number)[]): T[] => sqlite.raw.prepare(sql).all(...params) as T[];
  /** Pedidos creados por ese teléfono con sus líneas, opciones y bitácora. */
  function ordersOf(phone: string) {
    const rows = one<OrderRow>(`SELECT o.* FROM orders o JOIN wa_conversations c ON c.client_id = o.client_id WHERE c.client_phone = ? ORDER BY o.created_at`, phone);
    return rows.map((o) => ({
      ...o,
      items: one<{ name: string; qty: number; unit_price_cents: number; fudo_options: string | null; product_id: string }>(`SELECT product_id, name, qty, unit_price_cents, fudo_options FROM order_items WHERE order_id = ? ORDER BY name`, String(o.id)),
      events: one<{ event: string; detail: string | null }>(`SELECT event, detail FROM order_events WHERE order_id = ? ORDER BY created_at`, String(o.id)),
      clientName: one<{ name: string }>(`SELECT name FROM clients WHERE id = ?`, String(o.client_id))[0]?.name ?? null,
    }));
  }
  const takeover = (phone: string): boolean => one<{ human_takeover: number }>(`SELECT human_takeover FROM wa_conversations WHERE client_phone = ?`, phone)[0]?.human_takeover === 1;
  const intents = (): number => one<{ n: number }>("SELECT count(*) AS n FROM payment_intents")[0]!.n;
  const allOrders = (): number => one<{ n: number }>("SELECT count(*) AS n FROM orders")[0]!.n;

  return { say, sayBatch, allowModel: (phone: string, intent: string) => void modelIntent.set(phone, intent), ordersOf, takeover, intents, allOrders, sqlite, state, sent, appCalls, failures };
}

interface OrderRow {
  id: string;
  client_id: string;
  channel: string;
  notes: string | null;
  total_cents: number;
  fulfillment: string;
  delivery_fee_cents: number;
  delivery_address: string | null;
}

export type World = ReturnType<typeof createWorld>;
export { FIXTURE_SITE_PRODUCTS, FIXTURE_SITE_PROMOS };
