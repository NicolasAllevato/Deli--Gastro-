/** Quién escribió cada mensaje saliente (`wa_messages.sender`): se guarda en cada punto de escritura y se muestra en Conversaciones. */
import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { register } from "node:module";
import "./helpers/alias.ts";
import { createTestDb, actors } from "./helpers/sqlite-d1.ts";
import { executeD1Plan, type Plan } from "../src/lib/data/plan-sql.ts";

register("./helpers/route-hooks.mjs", import.meta.url);

const { createFakeClient } = await import("../src/lib/demo/fake-client.ts");
const { d1BotRepo, d1InboundRepo } = await import("../workers/whatsapp-bot/src/repo/d1.ts");
const { processWebhookEvents } = await import("../src/lib/whatsapp/inbound.ts");
const { notifyOrderEvent } = await import("../src/lib/whatsapp/notify.ts");
const promo = await import("../src/lib/whatsapp/promo-campaign.ts");
const campaigns = await import("../src/lib/whatsapp/campaigns.ts");
const invite = await import("../src/lib/whatsapp/invite-campaign.ts");
const { registrarMensajeReclamo } = await import("../src/lib/data/reclamos.ts");
const thread = await import("../src/app/api/whatsapp/conversations/[id]/route.ts");
const inbox = await import("../src/app/api/whatsapp/conversations/route.ts");
const { senderLabel, previewPrefix } = await import("../src/app/admin/conversaciones/_components/conversation-utils.ts");

const CONV = "00000000-0000-4000-8000-0000000000c1";
const PHONE = "5491155550001";
const CF_CONTEXT = Symbol.for("__cloudflare-context__");
const saved = { fetch: globalThis.fetch, token: process.env.WHATSAPP_ACCESS_TOKEN, phone: process.env.WHATSAPP_PHONE_NUMBER_ID };
let sqlite: ReturnType<typeof createTestDb>;
let db: ReturnType<typeof createFakeClient>;
let wamids = 0;

function connect(store: ReturnType<typeof createTestDb>): void {
  sqlite = store;
  (globalThis as Record<symbol, unknown>)[CF_CONTEXT] = { env: { DB: sqlite }, ctx: {}, cf: {} };
  db = createFakeClient({
    execute: async (plan) => executeD1Plan(sqlite, actors.system, plan as unknown as Plan),
    getUser: async () => null,
    signIn: async () => ({ error: { message: "no" } }),
    signOut: async () => {},
  });
  (globalThis as Record<string, unknown>).__routeDb = db;
  sqlite.raw.prepare("INSERT INTO clients (id, name, phone, phone_digits, wa_marketing_opt_in) VALUES ('c', 'Ana Prueba', ?, ?, 1)").run(`+${PHONE}`, PHONE.slice(-10));
  sqlite.raw.prepare("INSERT INTO wa_conversations (id, client_phone, client_id, last_inbound_at) VALUES (?, ?, 'c', ?)").run(CONV, PHONE, new Date().toISOString());
}

beforeEach(() => {
  process.env.WHATSAPP_ACCESS_TOKEN = "token-de-prueba";
  process.env.WHATSAPP_PHONE_NUMBER_ID = "111222333";
  globalThis.fetch = (async () => new Response(JSON.stringify({ messages: [{ id: `wamid.meta.${++wamids}` }] }), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
  connect(createTestDb());
});

afterEach(() => {
  delete (globalThis as Record<symbol, unknown>)[CF_CONTEXT];
  globalThis.fetch = saved.fetch;
  for (const [key, value] of [["WHATSAPP_ACCESS_TOKEN", saved.token], ["WHATSAPP_PHONE_NUMBER_ID", saved.phone]] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const senders = (): unknown[] => sqlite.raw.prepare("SELECT sender FROM wa_messages ORDER BY rowid").all().map((r) => (r as { sender: unknown }).sender);
const ctx = { params: Promise.resolve({ id: CONV }) };
const request = (body?: unknown) => new Request("http://local/api", body ? { method: "POST", body: JSON.stringify(body) } : undefined) as never;

const echo = (wamid: string) => processWebhookEvents(db as never, [{ kind: "echo", wamid, to: PHONE, phoneNumberId: "111222333", timestamp: 0, content: { type: "text", text: "desde el celu" } }] as never, { phoneNumberId: null } as never);
const manual = () => thread.POST(request({ text: "hola" }), ctx);
const notice = async () => {
  sqlite.raw.prepare("INSERT INTO orders (id, client_id, status, items_desc, total_cents, channel, fulfillment, created_at) VALUES ('o1', 'c', 'En Camino', '1x Muzza', 500000, 'web', 'delivery', ?)").run(new Date().toISOString());
  await notifyOrderEvent(db as never, "o1", "En Camino");
};

const campaign = async () => {
  const recipients = await campaigns.resolveRecipients(db as never, { kind: "all" });
  const created = (await promo.createPromoCampaign(db as never, { name: "P", message: "Hay promo", segment: { kind: "all" }, recipients }))!;
  await invite.runInviteBatch(db as never, created.id, {
    listTemplates: async () => [{ name: "promocion", status: "APPROVED", category: "MARKETING", language: "es_AR" }],
    sendTemplate: async () => "w-campana",
  } as never);
};

const WRITERS: [string, string, () => Promise<unknown>][] = [
  ["respuesta del bot", "bot", () => d1BotRepo(sqlite).saveOutbound(CONV, "w-bot", "hola")],
  ["eco en el Worker", "local", () => d1InboundRepo(sqlite).saveEcho(CONV, { wamid: "w-echo", type: "text", body: "hola" })],
  ["eco en la app", "local", () => echo("w-app-echo")],
  ["respuesta manual desde la app", "local", manual],
  ["mensaje de un reclamo", "local", async () => {
    sqlite.raw.prepare("INSERT INTO reclamos (id, numero, conversation_id, client_phone, client_id, motivo) VALUES ('r1', 1, ?, ?, 'c', 'x')").run(CONV, PHONE);
    await registrarMensajeReclamo(sqlite, actors.admin, { id: "r1", conversationId: CONV, wamid: "w-rec", texto: "hola" });
  }],
  ["aviso de un pedido", "sistema", notice],
  ["campaña de promoción", "sistema", campaign],
];

describe("cada punto de escritura guarda su autor", () => {
  for (const [name, sender, write] of WRITERS) {
    it(`${name}: ${sender}`, async () => {
      await write();
      assert.deepEqual(senders(), [sender]);
    });
  }
});

const MIGRATIONS = new URL("../d1/migrations/", import.meta.url);
const sql = (file: string): string => readFileSync(new URL(file, MIGRATIONS), "utf8");

describe("antes de aplicar la 0054", () => {
  beforeEach(() => {
    const store = createTestDb();
    store.raw.exec("ALTER TABLE wa_messages DROP COLUMN sender");
    connect(store);
  });
  for (const [name, , write] of WRITERS) {
    it(`${name}: el mensaje se guarda igual`, async () => {
      await write();
      assert.equal((sqlite.raw.prepare("SELECT COUNT(*) AS n FROM wa_messages WHERE direction = 'out'").get() as { n: number }).n, 1);
    });
  }
  it("el hilo y la lista se leen con sender null", async () => {
    await d1BotRepo(sqlite).saveOutbound(CONV, "w1", "hola");
    const body = (await (await thread.GET(request(), ctx)).json()) as { messages: { sender: unknown }[] };
    assert.equal(body.messages[0]!.sender, null);
    const list = (await (await inbox.GET(request())).json()) as { last: { sender: unknown; text: string } }[];
    assert.deepEqual([list[0]!.last.text, list[0]!.last.sender], ["hola", null]);
  });
});

describe("la API devuelve el autor", () => {
  it("hilo y lista", async () => {
    await d1BotRepo(sqlite).saveOutbound(CONV, "w1", "hola");
    const body = (await (await thread.GET(request(), ctx)).json()) as { messages: { sender: unknown }[] };
    assert.equal(body.messages[0]!.sender, "bot");
    const list = (await (await inbox.GET(request())).json()) as { last: { sender: unknown } }[];
    assert.equal(list[0]!.last.sender, "bot");
  });
});

describe("migración 0054 sobre una base con mensajes", () => {
  it("los mensajes previos quedan en NULL y solo se admiten los tres autores", () => {
    const raw = new DatabaseSync(":memory:");
    raw.exec(readFileSync(new URL("../d1/schema/0001_inicial.sql", import.meta.url), "utf8"));
    for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql") && f < "0054").sort()) raw.exec(sql(file));
    raw.exec("INSERT INTO wa_conversations (id, client_phone) VALUES ('w', '1'); INSERT INTO wa_messages (id, conversation_id, direction, type) VALUES ('viejo', 'w', 'out', 'text')");
    raw.exec(sql("0054_autor_de_mensajes.sql"));
    assert.equal((raw.prepare("SELECT sender FROM wa_messages WHERE id = 'viejo'").get() as { sender: unknown }).sender, null);
    for (const sender of ["bot", "local", "sistema"]) raw.prepare("INSERT INTO wa_messages (id, conversation_id, direction, type, sender) VALUES (?, 'w', 'out', 'text', ?)").run(sender, sender);
    assert.throws(() => raw.exec("INSERT INTO wa_messages (id, conversation_id, direction, type, sender) VALUES ('x', 'w', 'out', 'text', 'otro')"));
  });
});

describe("etiqueta del autor", () => {
  it("Bot, Local, Automático y nada con NULL", () => {
    assert.deepEqual(["bot", "local", "sistema", null, undefined].map(senderLabel), ["Bot", "Local", "Automático", null, null]);
  });
  it("prefijo del último mensaje en la lista", () => {
    assert.equal(previewPrefix("out", "bot"), "Bot: ");
    assert.equal(previewPrefix("out", "sistema"), "Automático: ");
    assert.equal(previewPrefix("out", null), "Vos: ");
    assert.equal(previewPrefix("in", null), "");
  });
});

describe("chat de ejemplo del demo", () => {
  it("muestra los tres autores sin tocar el seed de los tests", async () => {
    const { buildSeed } = await import("../src/lib/demo/seed.ts");
    const { withSampleChat } = await import("../src/lib/demo/sample-chat.ts");
    assert.equal(buildSeed().wa_messages.length, 0);
    const out = withSampleChat(buildSeed()).wa_messages.filter((m) => m.direction === "out").map((m) => m.sender);
    assert.deepEqual(out, ["bot", "local", "sistema"]);
  });
});
