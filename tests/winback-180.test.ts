/**
 * «Te extrañamos» a los 180 días sobre D1 real (node:sqlite) y Meta simulado: audiencia, una vez por día aunque corran dos a la vez,
 * interruptor, ventana horaria, plantilla aprobada, tope de 20, no repetir, retomar una campaña cortada y recomprobación antes de enviar.
 */
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createTestDb, actors } from "./helpers/sqlite-d1.ts";
import { executeD1Plan, type Plan } from "../src/lib/data/plan-sql.ts";

const { createFakeClient } = await import("../src/lib/demo/fake-client.ts");
const winback = await import("../src/lib/whatsapp/winback.ts");
const invite = await import("../src/lib/whatsapp/invite-campaign.ts");
const campaigns = await import("../src/lib/whatsapp/campaigns.ts");
const { segmentSchema } = await import("../src/lib/whatsapp/segment-schema.ts");
const { WhatsAppApiError } = await import("../src/lib/whatsapp/client.ts");

// 12:00 en Buenos Aires.
const NOW = new Date("2026-12-20T15:00:00.000Z");
const daysAgo = (n: number, from: Date = NOW) => new Date(from.getTime() - n * 86_400_000).toISOString();
const phone = (i: number) => `54911${String(3000000 + i)}`;

let sqlite: ReturnType<typeof createTestDb>;
let db: ReturnType<typeof createFakeClient>;
let failReads: string | null = null;

beforeEach(() => {
  sqlite = createTestDb();
  failReads = null;
  db = createFakeClient({
    execute: async (plan) => {
      const p = plan as unknown as { table: string };
      if (failReads && p.table === failReads) return { data: null, error: { message: "boom" }, count: null } as never;
      return executeD1Plan(sqlite, actors.system, plan as unknown as Plan);
    },
    getUser: async () => null,
    signIn: async () => ({ error: { message: "no" } }),
    signOut: async () => {},
  });
});

/** Cliente con permiso y conversación vinculada, y un pedido (por defecto de hace 200 días). */
function client(id: string, opts: { order?: number | null; optIn?: number; unsub?: boolean; linked?: boolean; status?: string; i?: number } = {}) {
  const i = opts.i ?? Number(id.replace(/\D/g, "") || 0);
  sqlite.raw.prepare(`INSERT INTO clients (id, name, phone, phone_digits, wa_marketing_opt_in, unsubscribed_at) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(id, `Cliente ${id}`, `+${phone(i)}`, phone(i).slice(-10), opts.optIn ?? 1, opts.unsub ? daysAgo(1) : null);
  if (opts.linked !== false) sqlite.raw.prepare(`INSERT INTO wa_conversations (id, client_phone, client_id) VALUES (?, ?, ?)`).run(`w-${id}`, phone(i), id);
  if (opts.order !== null) order(id, opts.order ?? 200, opts.status);
}
const order = (clientId: string, ago: number, status = "Finalizados") =>
  sqlite.raw.prepare(`INSERT INTO orders (id, client_id, status, items_desc, total_cents, channel, created_at) VALUES (?, ?, ?, 'x', 100000, 'whatsapp', ?)`).run(crypto.randomUUID(), clientId, status, daysAgo(ago));
const config = (key: string, value: unknown) => sqlite.raw.prepare(`INSERT OR REPLACE INTO global_config (key, value) VALUES (?, ?)`).run(key, JSON.stringify(value));

let wamid = 0;
function meta(opts: { status?: string; throwAt?: number } = {}) {
  const sent: string[] = [];
  return {
    sent,
    wa: {
      listTemplates: async () => [{ name: "promocion", status: opts.status ?? "APPROVED", category: "MARKETING", language: "es_AR" }],
      sendTemplate: async (to: string) => {
        if (opts.throwAt === sent.length + 1) throw new WhatsAppApiError(429, "límite");
        sent.push(to);
        return `wamid.${++wamid}`;
      },
    },
  };
}
const run = (m: ReturnType<typeof meta>, now: Date = NOW) => winback.runWinbackIfDue(db as never, now, { wa: m.wa as never });
const count = (sql: string) => (sqlite.raw.prepare(sql).get() as { n: number }).n;
const audience = async () => (await winback.loadWinbackAudience(db as never, NOW)).map((r) => r.id).sort();

describe("a quién va", () => {
  it("compró alguna vez y lleva más de 180 días: sí; el resto, no", async () => {
    client("c1");
    client("c2", { order: null });
    client("c3", { order: 100 });
    client("c4", { optIn: 0 });
    client("c5", { unsub: true });
    client("c6", { linked: false });
    client("c7", { status: "Cancelado" });
    assert.deepEqual(await audience(), ["c1"]);
  });

  it("una acreditación de puntos reciente o un mensaje entrante reciente cuentan como actividad; un débito o un mensaje saliente, no", async () => {
    client("c1"); client("c2"); client("c3"); client("c4");
    sqlite.raw.prepare(`INSERT INTO points_ledger (id, client_id, delta, description, created_at) VALUES ('l1', 'c1', 50, 'fudo', ?)`).run(daysAgo(10));
    sqlite.raw.prepare(`INSERT INTO points_ledger (id, client_id, delta, description, created_at) VALUES ('l0', 'c2', 100, 'viejo', ?)`).run(daysAgo(300));
    sqlite.raw.prepare(`INSERT INTO points_ledger (id, client_id, delta, description, created_at) VALUES ('l2', 'c2', -50, 'canje', ?)`).run(daysAgo(10));
    sqlite.raw.prepare(`INSERT INTO wa_messages (id, conversation_id, direction, type, body, created_at) VALUES ('m3', 'w-c3', 'in', 'text', 'hola', ?)`).run(daysAgo(20));
    sqlite.raw.prepare(`INSERT INTO wa_messages (id, conversation_id, direction, type, body, created_at) VALUES ('m4', 'w-c4', 'out', 'text', 'hola', ?)`).run(daysAgo(20));
    assert.deepEqual(await audience(), ["c2", "c4"]);
  });

  it("si una lectura falla, falla cerrado y lanza", async () => {
    client("c1");
    failReads = "points_ledger";
    await assert.rejects(audience());
  });
});

describe("corrida diaria", () => {
  it("manda una campaña promo con segmento winback, sin pasar por el tope manual", async () => {
    client("c1"); client("c2");
    const m = meta();
    const out = await run(m);
    assert.equal(out.sent, 2);
    assert.equal(m.sent.length, 2);
    const row = sqlite.raw.prepare(`SELECT kind, segment, message, name FROM wa_campaigns`).get() as { kind: string; segment: string; message: string; name: string };
    assert.equal(row.kind, "promo");
    assert.deepEqual(JSON.parse(row.segment), { kind: "winback", days: 180 });
    assert.equal(row.message, winback.WINBACK_MESSAGE);
    assert.match(row.name, /^Te extrañamos/);
    assert.equal(await campaigns.campaignsToday(db as never, NOW), 0);
  });

  it("una sola vez por día: la segunda corrida y dos simultáneas no duplican campaña ni envíos", async () => {
    client("c1"); client("c2");
    const m = meta();
    const both = await Promise.all([run(m), run(m)]);
    assert.deepEqual(both.map((o) => o.reason ?? "ok").sort(), ["ok", "ya_corrio_hoy"]);
    assert.equal((await run(m)).reason, "ya_corrio_hoy");
    assert.equal(count("SELECT COUNT(*) AS n FROM wa_campaigns"), 1);
    assert.equal(m.sent.length, 2);
  });

  it("no se repite a quien ya recibió uno después de su último pedido, ni al día siguiente", async () => {
    client("c1");
    const m = meta();
    await run(m);
    const next = new Date(NOW.getTime() + 86_400_000);
    assert.equal((await run(m, next)).reason, "sin_destinatarios");
    assert.equal(m.sent.length, 1);
  });

  it("al reclamar el día borra los reclamos de días anteriores y deja el de hoy", async () => {
    client("c1");
    config("winback_dia:2026-12-01", { at: "x" });
    config("otra_clave", { a: 1 });
    await run(meta());
    const keys = (sqlite.raw.prepare(`SELECT key FROM global_config WHERE key LIKE 'winback_dia:%' OR key = 'otra_clave' ORDER BY key`).all() as Array<{ key: string }>).map((r) => r.key);
    assert.deepEqual(keys, ["otra_clave", "winback_dia:2026-12-20"]);
  });

  it("tope de 20 por día", async () => {
    for (let i = 1; i <= 30; i++) client(`c${i}`);
    const m = meta();
    assert.equal((await run(m)).sent, 20);
    assert.equal(new Set(m.sent).size, 20);
    const next = new Date(NOW.getTime() + 86_400_000);
    assert.equal((await run(m, next)).sent, 10 + 0);
    assert.equal(m.sent.length, 30);
  });

  it("interruptor apagado, ilegible o fuera de la ventana: no hace nada", async () => {
    client("c1");
    const m = meta();
    config(winback.WINBACK_ENABLED_KEY, { activo: false });
    assert.equal((await run(m)).reason, "desactivado");
    failReads = "global_config";
    assert.equal((await run(m)).reason, "interruptor_ilegible");
    failReads = null;
    config(winback.WINBACK_ENABLED_KEY, { activo: true });
    assert.equal((await run(m, new Date("2026-12-20T13:59:00.000Z"))).reason, "fuera_de_horario");
    assert.equal((await run(m, new Date("2026-12-20T23:00:00.000Z"))).reason, "fuera_de_horario");
    assert.equal(m.sent.length, 0);
    assert.equal(count("SELECT COUNT(*) AS n FROM wa_campaigns"), 0);
  });

  it("sin la fila del interruptor está encendido", async () => {
    client("c1");
    assert.equal((await run(meta())).sent, 1);
  });

  it("plantilla sin aprobar: no crea nada, devuelve el motivo y no gasta el día", async () => {
    client("c1");
    const pending = meta({ status: "PENDING" });
    assert.equal((await run(pending)).reason, "plantilla_no_aprobada");
    assert.equal(count("SELECT COUNT(*) AS n FROM wa_campaigns"), 0);
    assert.equal((await run(meta())).sent, 1);
  });

  it("una campaña cortada por el límite de Meta se retoma al día siguiente sin crear otra ni repetir", async () => {
    for (let i = 1; i <= 8; i++) client(`c${i}`);
    const limited = meta({ throwAt: 4 });
    const first = await run(limited);
    assert.equal(first.reason, "frenada_limite");
    assert.equal(limited.sent.length, 3);
    const ok = meta();
    const second = await run(ok, new Date(NOW.getTime() + 86_400_000));
    assert.equal(second.campaignId, first.campaignId);
    assert.equal(count("SELECT COUNT(*) AS n FROM wa_campaigns"), 1);
    assert.equal(ok.sent.length, 5);
    assert.equal(new Set([...limited.sent, ...ok.sent]).size, 8);
  });

  it("un freno manual no se retoma solo", async () => {
    for (let i = 1; i <= 3; i++) client(`c${i}`);
    const limited = meta({ throwAt: 2 });
    const first = await run(limited);
    sqlite.raw.prepare(`UPDATE wa_campaigns SET stopped_at = ?, stop_reason = 'manual' WHERE id = ?`).run(NOW.toISOString(), first.campaignId!);
    const ok = meta();
    const second = await run(ok, new Date(NOW.getTime() + 86_400_000));
    assert.notEqual(second.campaignId, first.campaignId);
  });

  it("antes de enviar se vuelve a comprobar: quien pidió después de armarse la lista se saltea", async () => {
    client("c1"); client("c2");
    const created = (await import("../src/lib/whatsapp/promo-campaign.ts")).createPromoCampaign;
    const list = await winback.loadWinbackAudience(db as never, NOW);
    const c = (await created(db as never, { name: "T", message: winback.WINBACK_MESSAGE, segment: { kind: "winback", days: 180 }, recipients: list }))!;
    order("c1", 0);
    const m = meta();
    await invite.runInviteBatch(db as never, c.id, m.wa as never);
    assert.equal(m.sent.length, 1);
    const skipped = sqlite.raw.prepare(`SELECT client_id, error_code FROM wa_campaign_recipients WHERE status = 'skipped'`).get() as { client_id: string; error_code: string };
    assert.deepEqual({ ...skipped }, { client_id: "c1", error_code: "con_actividad" });
  });
});

describe("interruptor y API manual", () => {
  it("se guarda y se lee", async () => {
    await winback.saveWinbackEnabled(db as never, false);
    assert.equal(await winback.readWinbackEnabled(db as never), false);
    await winback.saveWinbackEnabled(db as never, true);
    assert.equal(await winback.readWinbackEnabled(db as never), true);
  });

  it("parseWinbackEnabled: sin fila encendido, valor raro apagado", () => {
    assert.equal(winback.parseWinbackEnabled(false, undefined), true);
    assert.equal(winback.parseWinbackEnabled(true, { activo: true }), true);
    assert.equal(winback.parseWinbackEnabled(true, { activo: false }), false);
    assert.equal(winback.parseWinbackEnabled(true, 1), false);
    assert.equal(winback.parseWinbackEnabled(true, "si"), false);
  });

  it("la API manual no acepta el segmento winback", () => {
    assert.equal(segmentSchema.safeParse({ kind: "winback", days: 180 }).success, false);
    assert.equal(segmentSchema.safeParse({ kind: "all" }).success, true);
  });
});
