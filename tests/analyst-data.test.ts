import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { anon, systemActor, ForbiddenError } from "../src/lib/data/actor.ts";
import {
  classifyError, botStats, courierStats, fudoSyncStats, inactiveCustomers, loyaltyStats, orderHealth, reclamosStats, sitePublishStats,
} from "../src/lib/data/analyst.ts";
import { createTestDb } from "./helpers/sqlite-d1.ts";

const NOW = new Date("2026-10-11T15:00:00.000Z");
const W = { from: "2026-10-05T03:00:00.000Z", to: "2026-10-12T03:00:00.000Z" };
const actor = systemActor("test");

describe("lecturas agregadas del analista (D1 real)", () => {
  it("todas corren sobre la base vacía y devuelven ceros", async () => {
    const db = createTestDb();
    assert.equal((await reclamosStats(db, actor, W)).total, 0);
    assert.deepEqual((await fudoSyncStats(db, actor, W)).kinds, []);
    assert.equal((await sitePublishStats(db, actor, W)).runs, 0);
    assert.equal((await orderHealth(db, actor, W, NOW)).stuckOpen, 0);
    assert.equal((await botStats(db, actor, W)).messagesIn, 0);
    assert.equal((await loyaltyStats(db, actor, W)).clients, 0);
    assert.deepEqual((await courierStats(db, actor, W, { from: "2026-10-05", to: "2026-10-12" })).workload, []);
    assert.equal((await inactiveCustomers(db, actor, NOW)).withOrders, 0);
  });

  it("cuenta sincronizaciones, publicaciones, bot y pedidos trabados sin devolver datos de clientes", async () => {
    const db = createTestDb();
    const { raw } = db;
    raw.exec(`INSERT INTO fudo_sync_runs (id, ran_at, ok, kind, error) VALUES
      ('a', '2026-10-10T10:00:00.000Z', 1, 'sales', NULL),
      ('b', '2026-10-11T10:00:00.000Z', 0, 'sales', 'timeout de Fudo')`);
    raw.exec(`INSERT INTO site_publish_runs (id, trigger, started_at, ok, summary) VALUES
      ('p1', 'cron', '2026-10-10T10:00:00.000Z', 1, '{}'), ('p2', 'manual', '2026-10-11T10:00:00.000Z', 0, '{"error":"x"}')`);
    raw.exec(`INSERT INTO wa_conversations (id, client_phone, contact_name, human_takeover, last_inbound_at, created_at)
      VALUES ('w1', '5491155551234', 'Juana', 1, '2026-10-10T12:00:00.000Z', '2026-10-10T11:00:00.000Z')`);
    raw.exec(`INSERT INTO wa_messages (id, conversation_id, direction, type, body, tokens, created_at) VALUES
      ('m1', 'w1', 'in', 'text', 'hola', NULL, '2026-10-10T12:00:00.000Z'), ('m2', 'w1', 'out', 'text', 'buenas', 250, '2026-10-10T12:00:01.000Z')`);
    raw.exec(`INSERT INTO orders (id, status, items_desc, created_at) VALUES ('o1', 'Recibidos', '1x Pizza', '2026-10-11T08:00:00.000Z')`);

    const sync = await fudoSyncStats(db, actor, W);
    assert.equal(sync.kinds[0].runs, 2);
    assert.equal(sync.kinds[0].failed, 1);
    assert.equal(sync.kinds[0].lastOkAt, "2026-10-10T10:00:00.000Z");
    assert.deepEqual(sync.recentErrors[0], { kind: "sales", at: "2026-10-11T10:00:00.000Z", categoria: "timeout" });

    const site = await sitePublishStats(db, actor, W);
    assert.deepEqual([site.runs, site.failed, site.porDisparador.cron], [2, 1, 1]);
    assert.deepEqual(site.recentErrors, [{ at: "2026-10-11T10:00:00.000Z", categoria: "otro" }]);

    const bot = await botStats(db, actor, W);
    assert.deepEqual([bot.conversationsActive, bot.handedToHuman, bot.messagesIn, bot.messagesOut, bot.tokens], [1, 1, 1, 1, 250]);
    assert.doesNotMatch(JSON.stringify(bot), /Juana|5491155551234/);

    const health = await orderHealth(db, actor, W, NOW);
    assert.equal(health.stuckOpen, 1);
  });

  it("agrega reclamos por categoría y reparte clientes inactivos por antigüedad", async () => {
    const db = createTestDb();
    const { raw } = db;
    raw.exec(`INSERT INTO reclamos (id, numero, conversation_id, client_phone, categoria, motivo, estado, created_at, updated_at, resolved_at) VALUES
      ('r1', 1, 'c1', '5491100000000', 'demora', 'tardó mucho', 'resuelto', '2026-10-10T10:00:00.000Z', '2026-10-10T11:00:00.000Z', '2026-10-10T11:00:00.000Z'),
      ('r2', 2, 'c2', '5491100000001', 'faltante', 'faltó la bebida', 'abierto', '2026-10-11T10:00:00.000Z', '2026-10-11T10:00:00.000Z', NULL)`);
    const r = await reclamosStats(db, actor, W);
    assert.equal(r.total, 2);
    assert.deepEqual(r.porCategoria, { demora: 1, faltante: 1 });
    assert.equal(r.minutosHastaResolver, 60);
    assert.equal(r.abiertosAhora, 1);
    assert.doesNotMatch(JSON.stringify(r), /5491100|tardó|bebida/);

    raw.exec(`INSERT INTO clients (id, name, is_anonymous) VALUES ('k1', 'A', 0), ('k2', 'B', 0)`);
    raw.exec(`INSERT INTO orders (id, client_id, status, items_desc, created_at) VALUES
      ('x1', 'k1', 'Finalizados', 'p', '2026-10-01T10:00:00.000Z'), ('x2', 'k2', 'Finalizados', 'p', '2026-06-01T10:00:00.000Z')`);
    const inactive = await inactiveCustomers(db, actor, NOW);
    assert.deepEqual([inactive.withOrders, inactive.inactive30, inactive.inactive90], [2, 1, 1]);
  });

  it("clasifica los errores en categorías sin pasar el texto libre", () => {
    assert.equal(classifyError("D1_ERROR: too many SQL variables"), "limite_in_d1");
    assert.equal(classifyError("fetch failed ECONNRESET", "conexion_sitio"), "conexion_sitio");
    assert.equal(classifyError("HTTP 401 Unauthorized"), "autenticacion");
    assert.equal(classifyError("Juana Perez 11 5555 1234 rompio algo"), "otro");
    assert.equal(classifyError(null), "sin_detalle");
  });

  it("la ultima corrida OK se ve aunque la ventana pedida sea corta (hasta 7 dias antes)", async () => {
    const db = createTestDb();
    db.raw.exec("INSERT INTO fudo_sync_runs (id, ran_at, ok, kind) VALUES ('old', '2026-10-08T10:00:00.000Z', 1, 'sales'), ('older', '2026-08-01T10:00:00.000Z', 1, 'sales')");
    const today = { from: "2026-10-11T03:00:00.000Z", to: "2026-10-12T03:00:00.000Z" };
    const s = await fudoSyncStats(db, actor, today);
    assert.deepEqual([s.kinds[0].runs, s.kinds[0].lastOkAt], [0, "2026-10-08T10:00:00.000Z"]);
  });

  it("exige personal o sistema", async () => {
    await assert.rejects(reclamosStats(createTestDb(), anon(), W), ForbiddenError);
  });
});
