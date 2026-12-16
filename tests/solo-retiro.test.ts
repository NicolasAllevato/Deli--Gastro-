/** Productos «Solo para retirar» (products.solo_retiro): catálogo admin, cotización del bot y lo que ve el bot. */
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createTestDb, seed, actors } from "./helpers/sqlite-d1.ts";
import { createDemoDb, type DemoDb } from "./helpers/demo-db.ts";
import * as cat from "../src/lib/data/catalog-admin.ts";
import { d1BotRepo } from "../workers/whatsapp-bot/src/repo/d1.ts";
import { planCatalogSync, type ExistingProduct } from "../workers/fudo-gateway/src/catalog.ts";
import { applyPlan } from "../workers/fudo-gateway/src/catalog-sync.ts";
import { cartaCategoryForModel, formatCartaSeccion, groupMenu } from "../workers/whatsapp-bot/src/bot/menu.ts";
import { deniesExistingProduct } from "../workers/whatsapp-bot/src/bot/draft-checks.ts";
import { QUOTE_MARKER } from "../workers/whatsapp-bot/src/orders/flow.ts";
import { processTurn, type TurnDeps } from "../workers/whatsapp-bot/src/bot/turn.ts";
import type { OrdersClient, OrderResponse } from "../workers/whatsapp-bot/src/orders/client.ts";
import type { BotRepo, CartaSeccion, HistoryItem, MenuItem } from "../workers/whatsapp-bot/src/repo/types.ts";

const { priceOrder, pickupOnlyMessage, PICKUP_ONLY } = await import("../src/lib/orders-create.ts");
const { SAMPLE_ADDRESSES } = await import("../src/lib/restaurant.ts");

type Product = { id: string; name: string; solo_retiro?: boolean };
const productId = (demo: DemoDb, name: string): string => String(demo.store.products.find((p) => p.name === name)!.id);
const flag = (demo: DemoDb, name: string, value: boolean | undefined): void => {
  (demo.store.products.find((p) => p.name === name) as unknown as Product).solo_retiro = value;
};
const point = { address: SAMPLE_ADDRESSES[0]!.address, lat: SAMPLE_ADDRESSES[0]!.lat, lng: SAMPLE_ADDRESSES[0]!.lng };
const NAME = "Hamburguesa Clásica";

describe("priceOrder con productos solo retiro", () => {
  it("el bot con envío: rechazado con pickup_only y el nombre del producto", async () => {
    const demo = createDemoDb();
    flag(demo, NAME, true);
    const r = await priceOrder(demo.db, [{ productId: productId(demo, NAME), qty: 1 }], point, { channel: "bot" });
    assert.ok(!r.ok);
    assert.equal(r.status, 409);
    assert.equal(r.code, PICKUP_ONLY);
    assert.equal(r.message, `${NAME} es solo para retirar por el local: no va con envío.`);
  });

  it("el bot con retiro: cotiza", async () => {
    const demo = createDemoDb();
    flag(demo, NAME, true);
    const r = await priceOrder(demo.db, [{ productId: productId(demo, NAME), qty: 1 }], null, { channel: "bot" });
    assert.ok(r.ok);
  });

  it("pedido mixto con envío: rechazado y nombra solo el producto de retiro", async () => {
    const demo = createDemoDb();
    flag(demo, NAME, true);
    const other = demo.store.products.find((p) => p.name !== NAME && p.is_active !== false)!;
    const r = await priceOrder(demo.db, [{ productId: productId(demo, NAME), qty: 1 }, { productId: String(other.id), qty: 1 }], point, { channel: "bot" });
    assert.ok(!r.ok);
    assert.equal(r.code, PICKUP_ONLY);
    assert.ok(r.message.includes(NAME) && !r.message.includes(String(other.name)));
  });

  it("desmarcado, o sin la columna (migración sin aplicar): cotiza con envío", async () => {
    for (const value of [false, undefined]) {
      const demo = createDemoDb();
      flag(demo, NAME, value);
      const r = await priceOrder(demo.db, [{ productId: productId(demo, NAME), qty: 1 }], point, { channel: "bot" });
      assert.ok(r.ok, String(value));
    }
  });

  it("el portal (canal web o sin canal) sigue vendiéndolo con envío, igual que hoy", async () => {
    const demo = createDemoDb();
    flag(demo, NAME, true);
    const items = [{ productId: productId(demo, NAME), qty: 1 }];
    assert.ok((await priceOrder(demo.db, items, point, { channel: "portal" })).ok);
    assert.ok((await priceOrder(demo.db, items, point)).ok);
  });

  it("el mensaje va en plural con varios productos", () => {
    assert.equal(pickupOnlyMessage(["A", "B", "C"]), "A, B y C son solo para retirar por el local: no van con envío.");
  });
});

describe("catálogo admin, sync de Fudo y repo del bot", () => {
  let db: ReturnType<typeof createTestDb>;
  beforeEach(() => {
    db = createTestDb();
    seed(db);
    db.raw.prepare("INSERT INTO products (id, name, price_cents, fudo_id, source, show_in_portal) VALUES ('p-fudo', 'De Fudo', 990000, 55, 'fudo', 1)").run();
  });

  it("la migración 0049 marca las 7 porciones por fudo_id y el resto queda en 0", () => {
    const sql = db.raw.prepare("SELECT sql FROM sqlite_master WHERE name = 'products'").get() as { sql: string };
    assert.match(sql.sql, /solo_retiro/);
    const migration = "UPDATE products SET solo_retiro = 1 WHERE fudo_id IN (24, 25, 26, 27, 28, 29, 30)";
    for (const id of [24, 29, 30, 64]) db.raw.prepare("INSERT INTO products (id, name, price_cents, fudo_id, source) VALUES (?, ?, 100, ?, 'fudo')").run(`x${id}`, `P${id}`, id);
    db.raw.prepare(migration).run();
    const marked = db.raw.prepare("SELECT fudo_id FROM products WHERE solo_retiro = 1 ORDER BY fudo_id").all() as { fudo_id: number }[];
    assert.deepEqual(marked.map((r) => r.fudo_id), [24, 29, 30]);
  });

  it("alta y edición guardan 0/1; en un producto de Fudo se puede marcar sin tocar lo que manda Fudo", async () => {
    const base = { name: "Porcion X", description: "", price: 100, image_url: "", category_id: null, is_active: true, points_per_100: null };
    const a = await cat.createProduct(db, actors.admin, "00000000-0000-4000-8000-0000000000a1", { ...base, solo_retiro: true });
    const b = await cat.createProduct(db, actors.admin, "00000000-0000-4000-8000-0000000000a2", base);
    assert.equal(a.solo_retiro, true);
    assert.equal(b.solo_retiro, false);
    const r = await cat.updateProduct(db, actors.admin, "p-fudo", { solo_retiro: true, name: "Otro", price: 1 });
    assert.equal(r.status, "ok");
    if (r.status !== "ok") return;
    assert.equal(r.row.solo_retiro, true);
    assert.deepEqual(r.ignored.sort(), ["name", "price"]);
  });

  it("el sync de Fudo no pisa solo_retiro aunque cambien nombre y precio", async () => {
    db.raw.prepare("UPDATE products SET solo_retiro = 1 WHERE id = 'p-fudo'").run();
    const products = (db.raw.prepare("SELECT id, name, fudo_id, price_cents, is_active, category_id FROM products").all() as Array<{
      id: string; name: string; fudo_id: number | null; price_cents: number; is_active: number; category_id: string | null;
    }>).map((r): ExistingProduct => ({ id: r.id, name: r.name, fudo_id: r.fudo_id, price: r.price_cents / 100, is_active: r.is_active === 1, category_id: r.category_id }));
    const plan = planCatalogSync({ fudoCategories: [], fudoProducts: [{ id: 55, name: "De Fudo 2", price: 12000, active: true, categoryId: null, sellAlone: true }], categories: [], products });
    await applyPlan({ DB: db } as never, plan, products);
    const row = db.raw.prepare("SELECT name, solo_retiro FROM products WHERE id = 'p-fudo'").get() as { name: string; solo_retiro: number };
    assert.equal(row.name, "De Fudo 2");
    assert.equal(row.solo_retiro, 1);
  });

  it("menu() trae solo_retiro solo en los marcados y sigue andando sin la columna", async () => {
    db.raw.prepare("UPDATE products SET solo_retiro = 1 WHERE id = 'p-fudo'").run();
    const menu = await d1BotRepo(db).menu();
    assert.equal(menu.find((p) => p.id === "p-fudo")?.solo_retiro, true);
    assert.ok(menu.filter((p) => p.id !== "p-fudo").every((p) => p.solo_retiro === undefined));
    const viejo = { prepare: (sql: string) => { if (sql.includes("solo_retiro")) throw new Error("no such column: p.solo_retiro"); return db.prepare(sql); }, batch: db.batch };
    const sinColumna = await d1BotRepo(viejo as never).menu();
    assert.ok(sinColumna.length > 0 && sinColumna.every((p) => p.solo_retiro === undefined));
  });
});

const pr = (id: string, price: number, soloRetiro = false) => ({ id, price, ...(soloRetiro ? { solo_retiro: true } : {}) });
const carta = (marcar: boolean): CartaSeccion[] => [
  {
    titulo: "Pizzas", columnas: ["8 porciones", "Porción"], estilo: "lista", nota: null, items: [
      { nombre: "Muzzarella", nota: null, productos: [pr("g-muzza", 25000), pr("p-muzza", 3600, marcar)] },
      { nombre: "Fugazzeta", nota: null, productos: [pr("g-fuga", 28000), pr("p-fuga", 3900, marcar)] },
    ],
  },
  { titulo: "Fainá", columnas: [], estilo: "lista", nota: null, items: [{ nombre: "Faina", nota: null, productos: [pr("faina", 2000)] }, { nombre: "Faina Gambeta", nota: null, productos: [pr("faina-g", 3200)] }] },
];

describe("el bot ve y aclara lo solo retiro", () => {
  const texto = (r: Record<string, unknown> | null) => ((r?.secciones ?? []) as { texto: string }[]).map((s) => s.texto).join("\n");

  it("la aclaración sale al pie solo si hay productos marcados, y desaparece al desmarcar", () => {
    assert.match(formatCartaSeccion(carta(true)[0]), /\nPorción: solo para retirar por el local, no va con envío\.$/);
    assert.doesNotMatch(formatCartaSeccion(carta(false)[0]), /retirar/);
  });

  it("«porciones» trae la aclaración y los ids marcados; desmarcadas no la traen", () => {
    const marcado = cartaCategoryForModel(carta(true), "porciones", true) as { secciones: { productos: { id: string; solo_retiro?: boolean }[] }[] };
    assert.match(texto(marcado), /Solo para retirar por el local, no va con envío\.\n🍕 Fainá/);
    assert.ok(marcado.secciones[0].productos.every((p) => p.solo_retiro === true));
    assert.doesNotMatch(texto(cartaCategoryForModel(carta(false), "porciones", true)), /retirar/);
  });

  it("fainá: «¿tenés fainá?» y «¿venden porciones de fainá?» la ofrecen con precio y sin aclaración de retiro", () => {
    for (const q of ["fainá", "porciones de fainá"]) {
      const r = cartaCategoryForModel(carta(true), q, true);
      assert.match(texto(r), /Faina — \$2\.000/, q);
      assert.match(texto(r), /Faina Gambeta — \$3\.200/, q);
      assert.doesNotMatch(texto(r), /retirar/, q);
    }
  });

  it("get_menu marca solo_retiro en el producto", () => {
    const menu: MenuItem[] = [{ id: "a", name: "Porcion X", description: null, price: 3600, category: "Platos", solo_retiro: true }, { id: "b", name: "Faina", description: null, price: 2000, category: "Platos" }];
    const items = groupMenu(menu, true)[0].productos;
    assert.equal(items[0].solo_retiro, true);
    assert.equal("solo_retiro" in items[1], false);
  });

  it("la guarda detecta como falsa «No tenemos porciones de fainá»", () => {
    const menu = [{ name: "Faina" }, { name: "Faina Gambeta" }];
    assert.ok(deniesExistingProduct("No tenemos porciones de fainá.", menu, carta(true)));
  });
});

const PID_PORCION = "11111111-1111-4111-8111-111111111111";
const PID_FAINA = "22222222-2222-4222-8222-222222222222";

function turnWorld(items: { id: string; name: string; price: number; soloRetiro?: boolean }[], quoteArgs: Record<string, unknown>) {
  const log: HistoryItem[] = [];
  const sent: string[] = [];
  const quotes: Record<string, unknown>[] = [];
  const repo: BotRepo = {
    getConversation: async (phone) => ({ id: "c1", phone, clientId: "cl1", displayName: "Ana", humanTakeover: false }),
    history: async (_c, limit) => log.slice(-limit),
    inboundCounts: async () => ({ lastMinute: 1, lastDay: 1 }),
    config: async () => ({ agente_activo: true, horario_apertura: "00:00", horario_cierre: "23:59", negocio_nombre: "Deli", bot_orders_enabled: true }),
    menu: async () => items.map((i) => ({ id: i.id, name: i.name, description: null, price: i.price, category: "Platos", ...(i.soloRetiro ? { solo_retiro: true } : {}) })),
    zones: async () => [],
    latestOrder: async () => null,
    setTakeover: async () => {},
    setMarketingOptIn: async () => 1,
    saveOutbound: async (_c, _w, body) => { sent.push(body); log.push({ direction: "out", body }); },
    saveTranscript: async () => {},
  };
  const ok = (data: Record<string, unknown>): OrderResponse => ({ ok: true, status: 200, data: { ok: true, ...data } });
  const orders: OrdersClient = {
    quote: async (body) => {
      quotes.push(body as unknown as Record<string, unknown>);
      const first = items.find((i) => i.id === (body.items[0] as { product_id: string }).product_id)!;
      if ("address" in body && first.soloRetiro) {
        return { ok: false, kind: "api", status: 422, code: "pickup_only", error: `${first.name} es solo para retirar por el local: no va con envío.` };
      }
      const pickup = (body as { fulfillment?: string }).fulfillment === "pickup";
      return ok({ lines: [{ name: first.name, qty: 1, price: first.price }], subtotal: first.price, delivery_fee: pickup ? 0 : 1500, total: first.price + (pickup ? 0 : 1500), resolved_address: "5000, Avenida Rivadavia, Caballito", points: 0, ...(pickup ? { fulfillment: "pickup" } : {}) });
    },
    confirm: async () => ok({ order_code: "A-1", total: 1 }),
    cancel: async () => ok({}),
    status: async () => ok({ found: false }),
  };
  const run: TurnDeps["run"] = async (_m, input) => {
    if ("response_format" in input) return { response: JSON.stringify({ intent: "pedido_nuevo", confidence: 0.95 }) };
    const tools = (input.messages as { role: string }[]).filter((m) => m.role === "tool").length;
    return tools < 1 ? { tool_calls: [{ name: "quote_order", arguments: quoteArgs }] } : { response: "x" };
  };
  let n = 0;
  const deps: TurnDeps = { repo, run, transcribe: async () => null, send: async () => `o-${++n}`, appUrl: "https://dely.opsyn.app", orders, log: () => {} };
  const send = (text: string) => {
    log.push({ direction: "in", body: text });
    return processTurn({ phone: "5491100000012", text, wamids: [`w${log.length}`], audios: [], receivedAt: 0 }, deps);
  };
  return { send, sent, quotes };
}

describe("turno: pedir productos solo retiro", () => {
  const porcion = { id: PID_PORCION, name: "Porcion Muzzarella", price: 3600, soloRetiro: true };

  it("porción con dirección: texto fijo con el producto y la pregunta de retiro", async () => {
    const w = turnWorld([porcion], { items: [{ product_id: PID_PORCION, qty: 2 }], address: "Rivadavia 5000" });
    await w.send("2 porciones de muzza a Rivadavia 5000");
    assert.equal(w.sent.length, 1);
    assert.match(w.sent[0], /^Porcion Muzzarella es solo para retirar por el local: no va con envío\. ¿Lo retirás por el local \(.+\) o lo saco del pedido\?$/);
  });

  it("solo porciones y sin modalidad ni dirección: cotiza retiro sin preguntar envío o retiro", async () => {
    const w = turnWorld([porcion], { items: [{ product_id: PID_PORCION, qty: 2 }] });
    await w.send("quiero 2 porciones de muzza");
    assert.equal((w.quotes[0] as { fulfillment?: string }).fulfillment, "pickup");
    assert.ok(w.sent[0].startsWith(QUOTE_MARKER));
    assert.match(w.sent[0], /Retir/i);
  });

  it("una fainá con envío cotiza normal", async () => {
    const w = turnWorld([porcion, { id: PID_FAINA, name: "Faina", price: 2000 }], { items: [{ product_id: PID_FAINA, qty: 1 }], address: "Rivadavia 5000" });
    await w.send("una faina a Rivadavia 5000");
    assert.ok(w.sent[0].startsWith(QUOTE_MARKER));
    assert.equal((w.quotes[0] as { address?: string }).address, "Rivadavia 5000");
  });
});
