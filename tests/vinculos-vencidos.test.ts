/**
 * Barrido de vinculaciones sin continuidad (187 días), BAJA que alcanza a las fichas atadas a la conversación y freno de «te extrañamos» si se apaga el interruptor en medio del envío. D1 real (node:sqlite) y Meta simulado.
 */
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createTestDb, actors } from "./helpers/sqlite-d1.ts";
import { callBot } from "./helpers/bot-call.ts";
import { executeD1Plan, type Plan } from "../src/lib/data/plan-sql.ts";

const { createFakeClient } = await import("../src/lib/demo/fake-client.ts");
const { expireStaleLinks } = await import("../src/lib/data/client-link-sweep.ts");
const { hasContinuity, SWEEP_AFTER_DAYS } = await import("../src/lib/clients/link-continuity.ts");
const { runOncePerDay } = await import("../src/lib/daily-claim.ts");
const { d1BotRepo } = await import("../workers/whatsapp-bot/src/repo/d1.ts");
const winback = await import("../src/lib/whatsapp/winback.ts");
const invite = await import("../src/lib/whatsapp/invite-campaign.ts");
const promo = await import("../src/lib/whatsapp/promo-campaign.ts");

const NOW = new Date("2026-12-20T15:00:00.000Z");
const ago = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

let sqlite: ReturnType<typeof createTestDb>;
let db: ReturnType<typeof createFakeClient>;
beforeEach(() => {
  sqlite = createTestDb();
  db = createFakeClient({
    execute: async (plan) => executeD1Plan(sqlite, actors.system, plan as unknown as Plan),
    getUser: async () => null,
    signIn: async () => ({ error: { message: "no" } }),
    signOut: async () => {},
  });
});

let seq = 0;
/** Cuenta vinculada hace `verifiedAgo` días con su conversación y los pedidos (hace N días) que se indiquen. */
function account(id: string, verifiedAgo: number, orders: number[] = [], credit = 0) {
  const digits = String(1100000000 + ++seq);
  sqlite.raw.prepare(`INSERT INTO clients (id, name, phone, phone_digits, phone_verified_at, wa_marketing_opt_in) VALUES (?, ?, ?, ?, ?, 1)`).run(id, id, `+549${digits}`, digits, ago(verifiedAgo));
  sqlite.raw.prepare(`INSERT INTO wa_conversations (id, client_phone, client_id) VALUES (?, ?, ?)`).run(`w-${id}`, `549${digits}`, id);
  for (const o of orders) sqlite.raw.prepare(`INSERT INTO orders (id, client_id, status, items_desc, total_cents, created_at) VALUES (?, ?, 'Finalizados', 'x', 100, ?)`).run(crypto.randomUUID(), id, ago(o));
  if (credit > 0) sqlite.raw.prepare(`INSERT INTO credit_ledger (id, client_id, delta_cents, motivo, idempotency_key) VALUES (?, ?, ?, 'reclamo', ?)`).run(crypto.randomUUID(), id, credit * 100, `k-${id}`);
}
const verified = (id: string) => (sqlite.raw.prepare(`SELECT phone_verified_at AS v FROM clients WHERE id = ?`).get(id) as { v: string | null }).v;
const convClient = (id: string) => (sqlite.raw.prepare(`SELECT client_id AS c FROM wa_conversations WHERE id = ?`).get(`w-${id}`) as { c: string | null }).c;

describe("hasContinuity", () => {
  const D = 86_400_000;
  it("un pedido nuevo no tapa un hueco anterior", () => {
    assert.equal(hasContinuity(0, [200 * D, 399 * D], 400 * D, 187), false);
    assert.equal(hasContinuity(0, [100 * D, 200 * D, 300 * D], 400 * D, 187), true);
    assert.equal(hasContinuity(0, [], 400 * D, 187), false);
    assert.equal(hasContinuity(0, [Number.NaN], 100 * D, 187), false);
  });
});

describe("barrido de vinculaciones vencidas", () => {
  it("suelta las cuentas con hueco de más de 187 días y deja las sanas; los puntos y el saldo quedan", async () => {
    account("sin-mov", 400);
    account("hueco", 400, [200, 1]);
    account("sana", 400, [300, 200, 100, 10]);
    account("margen", 185);
    account("justo-vencida", 190);
    sqlite.raw.prepare(`UPDATE clients SET total_points = 90 WHERE id = 'sin-mov'`).run();
    const out = await expireStaleLinks(sqlite, NOW);
    assert.deepEqual(out, { candidates: 3, expired: 3, failed: 0 });
    for (const id of ["sin-mov", "hueco", "justo-vencida"]) {
      assert.equal(verified(id), null, id);
      assert.equal(convClient(id), null, id);
    }
    for (const id of ["sana", "margen"]) {
      assert.ok(verified(id), id);
      assert.equal(convClient(id), id, id);
    }
    assert.equal((sqlite.raw.prepare(`SELECT total_points AS p FROM clients WHERE id = 'sin-mov'`).get() as { p: number }).p, 90);
    const audit = sqlite.raw.prepare(`SELECT detail FROM audit_log WHERE action = 'cliente.desvinculo_whatsapp'`).all() as Array<{ detail: string }>;
    assert.equal(audit.length, 3);
    assert.ok(audit.every((a) => JSON.parse(a.detail).via === "vencimiento"));
  });

  it("es idempotente: la segunda corrida no encuentra nada", async () => {
    account("a", 400);
    await expireStaleLinks(sqlite, NOW);
    assert.deepEqual(await expireStaleLinks(sqlite, NOW), { candidates: 0, expired: 0, failed: 0 });
  });

  it("con más cuentas sanas que el tope, las vencidas igual se procesan", async () => {
    for (let i = 0; i < 4; i++) account(`sana${i}`, 400, [300, 200, 100, 10]);
    account("vencida", 400);
    const out = await expireStaleLinks(sqlite, NOW, 2);
    assert.equal(out.expired, 1);
    assert.equal(verified("vencida"), null);
  });

  it("una cuenta cuya vinculación cambió entre la lectura y la escritura falla sola y no frena a las demás", async () => {
    account("a", 400);
    account("b", 401);
    const real = sqlite.prepare.bind(sqlite);
    let swapped = false;
    const wrapped = Object.assign(Object.create(sqlite), {
      prepare: (sql: string) => {
        const stmt = real(sql);
        if (!swapped && sql.includes("UPDATE clients SET phone_verified_at = NULL")) {
          swapped = true;
          sqlite.raw.prepare(`UPDATE clients SET phone_verified_at = ? WHERE id = 'b'`).run(ago(1));
        }
        return stmt;
      },
    });
    const out = await expireStaleLinks(wrapped, NOW);
    assert.equal(out.candidates, 2);
    assert.equal(out.expired + out.failed, 2);
    assert.equal(out.failed, 1);
    assert.equal(verified("b"), ago(1));
  });

  it("cotizar sin canje desde un número vencido ya no aplica el saldo a favor del titular anterior", async () => {
    account("vieja", 400, [], 1000);
    const { newDemo, call, quoteBody } = callBot;
    const demo = newDemo();
    const sofia = demo.store.clients[0]!;
    Object.assign(sofia, { phone_verified_at: ago(400), credit: 1000 });
    demo.store.wa_conversations[0]!.client_id = sofia.id;
    // Los pedidos abiertos del seed toparían con el límite de pedidos en curso del bot.
    for (const o of demo.store.orders) if (o.client_id === sofia.id && o.status !== "Cancelado") o.status = "Finalizados";
    assert.equal((await call(demo, "quote", quoteBody(demo))).body.credit_applied, 1000);
    await expireStaleLinks(sqlite, NOW);
    demo.store.wa_conversations[0]!.client_id = convClient("vieja");
    const after = await call(demo, "quote", quoteBody(demo));
    assert.equal(after.body.credit_applied, 0);
    assert.equal(demo.store.wa_conversations[0]!.client_id, null, "no se reengancha la ficha");
  });

  it("el margen es de 187 días", () => assert.equal(SWEEP_AFTER_DAYS, 187));
});

describe("BAJA completa", () => {
  it("la BAJA alcanza a la ficha atada a la conversación de ese número aunque su teléfono sea otro; el ALTA no", async () => {
    sqlite.raw.prepare(`INSERT INTO clients (id, name, phone, phone_digits, wa_marketing_opt_in) VALUES ('cuenta', 'C', '+5491100000001', '1100000001', 1)`).run();
    sqlite.raw.prepare(`INSERT INTO wa_conversations (id, client_phone, client_id) VALUES ('w1', '5491155550101', 'cuenta')`).run();
    const bot = d1BotRepo(sqlite);
    assert.equal(await bot.setMarketingOptIn("5491155550101", false), 1);
    const row = () => sqlite.raw.prepare(`SELECT wa_marketing_opt_in AS o, unsubscribed_at AS u FROM clients WHERE id = 'cuenta'`).get() as { o: number; u: string | null };
    assert.equal(row().o, 0);
    assert.ok(row().u);
    assert.equal(await bot.setMarketingOptIn("5491155550101", true), 0, "el alta solo mira el teléfono de la ficha");
  });
});

describe("«te extrañamos»: interruptor apagado en medio del envío", () => {
  it("frena la campaña con motivo manual y deja al destinatario pendiente, sin enviar", async () => {
    for (let i = 1; i <= 2; i++) {
      sqlite.raw.prepare(`INSERT INTO clients (id, name, phone, phone_digits, wa_marketing_opt_in) VALUES (?, ?, ?, ?, 1)`).run(`c${i}`, `C${i}`, `+54911555503${i}0`, `155550303${i}`.slice(0, 10).padEnd(10, "0"));
      sqlite.raw.prepare(`INSERT INTO wa_conversations (id, client_phone, client_id) VALUES (?, ?, ?)`).run(`wc${i}`, `54911555503${i}0`, `c${i}`);
    }
    const list = [
      { id: "c1", name: "C1", phone: "5491155550310" },
      { id: "c2", name: "C2", phone: "5491155550320" },
    ];
    const created = (await promo.createPromoCampaign(db as never, { name: "T", message: winback.WINBACK_MESSAGE, segment: { kind: "winback", days: 180 }, recipients: list }))!;
    await winback.saveWinbackEnabled(db as never, false);
    const sent: string[] = [];
    const wa = {
      listTemplates: async () => [{ name: "promocion", status: "APPROVED", category: "MARKETING", language: "es_AR" }],
      sendTemplate: async (to: string) => (sent.push(to), "w"),
    };
    const result = await invite.runInviteBatch(db as never, created.id, wa as never);
    assert.deepEqual({ state: result.state, stopReason: result.stopReason, pending: result.counts.pending, skipped: result.counts.skipped }, { state: "stopped", stopReason: "manual", pending: 2, skipped: 0 });
    assert.equal(sent.length, 0);
  });
});

describe("una vez por día (reclamo de clave única)", () => {
  const keys = () => (sqlite.raw.prepare(`SELECT key FROM global_config WHERE key LIKE '%_dia:%' ORDER BY key`).all() as Array<{ key: string }>).map((r) => r.key);

  it("el barrido corre una sola vez por día aunque el cron pase varias veces, o dos a la vez", async () => {
    let runs = 0;
    const task = async () => (runs++, { candidates: 0, expired: 0, failed: 0 });
    const out = await Promise.all([1, 2, 3].map(() => runOncePerDay(db, "vinculos_dia:", NOW, task)));
    assert.equal(runs, 1);
    assert.equal((out as Array<{ ran: boolean }>).filter((o) => o.ran).length, 1);
    await runOncePerDay(db, "vinculos_dia:", NOW, task);
    assert.equal(runs, 1);
  });

  it("si la tarea lanza o queda algo sin revisar, libera el día para el próximo tick", async () => {
    await assert.rejects(runOncePerDay(db, "vinculos_dia:", NOW, async () => { throw new Error("lectura"); }));
    assert.deepEqual(keys(), []);
    const incomplete = { candidates: 1, expired: 0, failed: 1 };
    await runOncePerDay(db, "vinculos_dia:", NOW, async () => incomplete, (r: { failed: number }) => r.failed > 0);
    assert.deepEqual(keys(), []);
    let runs = 0;
    await runOncePerDay(db, "vinculos_dia:", NOW, async () => (runs++, incomplete));
    assert.equal(runs, 1);
    assert.deepEqual(keys(), ["vinculos_dia:2026-12-20"]);
  });

  it("la limpieza de un prefijo no borra el reclamo del otro", async () => {
    sqlite.raw.prepare(`INSERT INTO global_config (key, value) VALUES ('winback_dia:2026-12-01', '{}'), ('vinculos_dia:2026-12-01', '{}')`).run();
    await runOncePerDay(db, "vinculos_dia:", NOW, async () => 1);
    assert.deepEqual(keys(), ["vinculos_dia:2026-12-20", "winback_dia:2026-12-01"]);
  });
});

describe("«te extrañamos»: reclamo del día", () => {
  const NOW_BA_NOON = NOW; // 12:00 en Buenos Aires
  function clientWithOrder() {
    sqlite.raw.prepare(`INSERT INTO clients (id, name, phone, phone_digits, wa_marketing_opt_in) VALUES ('c1', 'C1', '+5491155550999', '1155550999', 1)`).run();
    sqlite.raw.prepare(`INSERT INTO wa_conversations (id, client_phone, client_id) VALUES ('wx', '5491155550999', 'c1')`).run();
    sqlite.raw.prepare(`INSERT INTO orders (id, client_id, status, items_desc, total_cents, created_at) VALUES ('ox', 'c1', 'Finalizados', 'x', 100, ?)`).run(ago(300));
  }

  it("si ya existe el reclamo de hoy responde ya_corrio_hoy sin llamar a Meta", async () => {
    clientWithOrder();
    sqlite.raw.prepare(`INSERT INTO global_config (key, value) VALUES ('winback_dia:2026-12-20', '{}')`).run();
    let metaCalls = 0;
    const wa = { listTemplates: async () => (metaCalls++, []), sendTemplate: async () => "x" };
    const out = await winback.runWinbackIfDue(db as never, NOW_BA_NOON, { wa: wa as never });
    assert.equal(out.reason, "ya_corrio_hoy");
    assert.equal(metaCalls, 0);
  });

  it("si falla el armado de la audiencia antes de crear la campaña, libera el día", async () => {
    clientWithOrder();
    const broken = createFakeClient({
      execute: async (plan) => {
        if ((plan as unknown as { table: string }).table === "points_ledger") return { data: null, error: { message: "boom" }, count: null } as never;
        return executeD1Plan(sqlite, actors.system, plan as unknown as Plan);
      },
      getUser: async () => null,
      signIn: async () => ({ error: { message: "no" } }),
      signOut: async () => {},
    });
    const wa = { listTemplates: async () => [{ name: "promocion", status: "APPROVED", category: "MARKETING", language: "es_AR" }], sendTemplate: async () => "x" };
    await assert.rejects(winback.runWinbackIfDue(broken as never, NOW_BA_NOON, { wa: wa as never }));
    assert.equal((sqlite.raw.prepare(`SELECT COUNT(*) AS n FROM global_config WHERE key LIKE 'winback_dia:%'`).get() as { n: number }).n, 0);
    assert.equal((await winback.runWinbackIfDue(db as never, NOW_BA_NOON, { wa: wa as never })).reason, undefined);
  });
});
