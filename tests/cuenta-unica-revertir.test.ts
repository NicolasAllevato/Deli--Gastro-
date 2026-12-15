/**
 * Deshacer una vinculación de WhatsApp desde el admin (D1 real con node:sqlite): vuelve todo a las fichas de origen, la cuenta que ya
 * gastó puntos o saldo no queda en negativo, la segunda reversa no hace nada, solo el admin puede y Fudo queda intacto.
 */
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createTestDb, actors } from "./helpers/sqlite-d1.ts";
import { readRoute } from "./helpers/route-guards.ts";

const link = await import("../src/lib/data/client-link.ts");
const revert = await import("../src/lib/data/client-link-revert.ts");
const { ForbiddenError } = await import("../src/lib/data/actor.ts");
const P = await import("../src/lib/auth/permissions.ts");

const SECRET = "secreto-de-prueba";
const T0 = new Date("2026-12-14T15:00:00.000Z");
const at = (ms: number) => () => new Date(T0.getTime() + ms);
const opts = (ms = 0) => ({ secret: SECRET, now: at(ms) });
const PHONE = "5491155551234";
const TAIL = "1155551234";
const user = actors.ana;
const admin = actors.admin;

let db: ReturnType<typeof createTestDb>;
type Row = Record<string, unknown>;
const one = (sql: string, ...p: Array<string | number | null>): Row => ({ ...(db.raw.prepare(sql).get(...p) as Row) });

function seed() {
  db.raw.exec(`INSERT INTO "user" (id, email, role, name, createdAt, updatedAt) VALUES ('u-ana', 'ana.perez@correo.com', 'cliente', 'Ana Pérez', 'x', 'x')`);
  db.raw.exec(`INSERT INTO clients (id, user_id, name, phone, phone_digits, source) VALUES ('acc', 'u-ana', 'Ana Pérez', '+5491100000000', '1100000000', 'app')`);
  db.raw.exec(`INSERT INTO points_ledger (id, client_id, delta, description) VALUES ('pl-acc', 'acc', 40, 'alta')`);
  db.raw.exec(`INSERT INTO clients (id, name, phone, phone_digits, source, wa_marketing_opt_in) VALUES ('wa1', 'Ana WA', '${PHONE}', '${TAIL}', 'app', 1)`);
  db.raw.exec(`INSERT INTO clients (id, name, phone, phone_digits, address, source, fudo_customer_id) VALUES ('fd1', 'Ana Fudo', '${PHONE}', '${TAIL}', 'Calle 1', 'fudo', 9)`);
  db.raw.exec(`INSERT INTO wa_conversations (id, client_phone, client_id) VALUES ('conv1', '${PHONE}', 'wa1')`);
  db.raw.exec(`INSERT INTO orders (id, client_id, items_desc, total_cents, channel) VALUES ('o-wa', 'wa1', 'Muzza', 100000, 'whatsapp')`);
  db.raw.exec(`INSERT INTO orders (id, client_id, items_desc, total_cents, channel) VALUES ('o-fudo', 'fd1', 'Fugazza', 100000, 'fudo')`);
  db.raw.exec(`INSERT INTO reviews (id, order_id, client_id, rating) VALUES ('rv-wa', 'o-wa', 'wa1', 5)`);
  db.raw.exec(`INSERT INTO reviews (id, order_id, client_id, rating) VALUES ('rv-fudo', 'o-fudo', 'fd1', 4)`);
  db.raw.exec(`INSERT INTO points_ledger (id, client_id, order_id, delta, description, idempotency_key) VALUES ('pl-wa', 'wa1', 'o-wa', 120, 'compra', 'earn:o-wa')`);
  db.raw.exec(`INSERT INTO points_ledger (id, client_id, order_id, delta, description, idempotency_key) VALUES ('pl-fd', 'fd1', 'o-fudo', 50, 'fudo', 'earn:o-fudo')`);
  db.raw.exec(`INSERT INTO credit_ledger (id, client_id, delta_cents, motivo, idempotency_key, expires_at) VALUES ('cl-wa', 'wa1', 500000, 'reclamo', 'k-credit', '2027-03-01T00:00:00.000Z')`);
  db.raw.exec(`INSERT INTO reclamos (id, numero, conversation_id, client_phone, client_id, motivo) VALUES ('rec1', 1, 'conv1', '${PHONE}', 'wa1', 'frío')`);
  db.raw
    .prepare("INSERT INTO payment_intents (id, client_id, channel, total_cents, snapshot, expires_at) VALUES ('pi1', 'wa1', 'whatsapp', 500000, ?, '2099-01-01T00:00:00.000Z')")
    .run(JSON.stringify({ clientId: "wa1", creditApplied: 2000 }));
}

beforeEach(() => {
  db = createTestDb();
  seed();
});

async function linked(): Promise<string> {
  const c = await link.createLinkCode(db, user, opts());
  assert.ok(c.ok);
  assert.equal((await link.askLink(db, { conversationId: "conv1", code: c.code }, opts(1000))).kind, "asked");
  db.raw.exec(`INSERT INTO wa_messages (id, conversation_id, direction, type, body, created_at) VALUES ('q1', 'conv1', 'out', 'text', 'Para seguir, respondé VINCULAR.', '${new Date(T0.getTime() + 1100).toISOString()}')`);
  assert.equal((await link.answerLink(db, { conversationId: "conv1", answer: "yes" }, opts(2000))).kind, "confirmed");
  assert.equal((await link.confirmLink(db, user, opts(3000))).kind, "linked");
  return String(one("SELECT id FROM audit_log WHERE action = 'cliente.vinculo_whatsapp'").id);
}

/** El saldo guardado de cada ficha coincide con la suma de sus asientos. */
function assertLedgersMatchTotals(): void {
  const rows = db.raw
    .prepare(
      `SELECT c.id AS id, c.total_points AS p, c.credit_cents AS c,
         COALESCE((SELECT SUM(delta) FROM points_ledger WHERE client_id = c.id), 0) AS lp,
         COALESCE((SELECT SUM(delta_cents) FROM credit_ledger WHERE client_id = c.id), 0) AS lc
       FROM clients c`,
    )
    .all() as Array<{ id: string; p: number; c: number; lp: number; lc: number }>;
  for (const r of rows) {
    assert.ok(r.p >= 0 && r.c >= 0, `${r.id} quedó en negativo`);
    assert.equal(r.p, r.lp, `${r.id}: puntos y asientos no coinciden`);
    assert.equal(r.c, r.lc, `${r.id}: saldo y asientos no coinciden`);
  }
}

describe("deshacer vinculación: reversa completa", () => {
  it("devuelve puntos, saldo, pedidos, reseñas, reclamos, pagos y conversación; la cuenta queda sin WhatsApp", async () => {
    const auditId = await linked();
    const preview = await revert.previewRevert(db, admin, "acc");
    assert.deepEqual(preview, { kind: "ready", auditId, puntos: 170, saldoCents: 500000, pedidos: 1, faltantePuntos: 0, faltanteSaldoCents: 0, origenes: 2 });

    const r = await revert.revertLink(db, admin, auditId);
    assert.deepEqual(r, { kind: "reverted", puntos: 170, saldoCents: 500000, pedidos: 1, faltantePuntos: 0, faltanteSaldoCents: 0 });

    assert.deepEqual(one("SELECT total_points, credit_cents, tier, phone_verified_at FROM clients WHERE id = 'acc'"), { total_points: 40, credit_cents: 0, tier: "Bronce", phone_verified_at: null });
    assert.deepEqual(one("SELECT total_points, credit_cents, tier FROM clients WHERE id = 'wa1'"), { total_points: 120, credit_cents: 500000, tier: "Bronce" });
    assert.deepEqual(one("SELECT total_points, credit_cents FROM clients WHERE id = 'fd1'"), { total_points: 50, credit_cents: 0 });
    assert.equal(one("SELECT client_id AS c FROM points_ledger WHERE id = 'pl-wa'").c, "wa1");
    assert.equal(one("SELECT client_id AS c FROM points_ledger WHERE id = 'pl-fd'").c, "fd1");
    assert.deepEqual(one("SELECT client_id, expires_at FROM credit_ledger WHERE id = 'cl-wa'"), { client_id: "wa1", expires_at: "2027-03-01T00:00:00.000Z" });
    assert.equal(one("SELECT client_id AS c FROM orders WHERE id = 'o-wa'").c, "wa1");
    assert.equal(one("SELECT client_id AS c FROM reviews WHERE id = 'rv-wa'").c, "wa1");
    assert.equal(one("SELECT client_id AS c FROM reclamos WHERE id = 'rec1'").c, "wa1");
    const pi = one("SELECT client_id, snapshot FROM payment_intents WHERE id = 'pi1'");
    assert.equal(pi.client_id, "wa1");
    assert.equal(JSON.parse(String(pi.snapshot)).clientId, "wa1");
    assert.equal(one("SELECT client_id AS c FROM wa_conversations WHERE id = 'conv1'").c, "wa1");
    assertLedgersMatchTotals();
  });

  it("registra quién lo hizo, sin datos personales", async () => {
    const auditId = await linked();
    await revert.revertLink(db, admin, auditId);
    const row = one("SELECT id, actor_id, actor_email, detail FROM audit_log WHERE action = 'cliente.vinculo_revertido'");
    assert.equal(row.id, `vinculo-revertido:${auditId}`);
    assert.equal(row.actor_id, "u-admin");
    assert.equal(row.actor_email, null);
    assert.ok(!String(row.detail).includes(TAIL));
    assert.equal(JSON.parse(String(row.detail)).auditoria, auditId);
  });

  it("recalcula el nivel de la cuenta y de la ficha de origen", async () => {
    db.raw.exec(`INSERT INTO points_ledger (id, client_id, delta, description) VALUES ('pl-big', 'wa1', 100, 'x')`);
    const auditId = await linked();
    assert.equal(one("SELECT tier FROM clients WHERE id = 'acc'").tier, "Oro");
    await revert.revertLink(db, admin, auditId);
    assert.equal(one("SELECT tier FROM clients WHERE id = 'acc'").tier, "Bronce");
    assert.equal(one("SELECT tier FROM clients WHERE id = 'wa1'").tier, "Plata");
  });
});

describe("deshacer vinculación: cuenta que ya gastó", () => {
  it("devuelve lo que haya, no queda en negativo y deja constancia del faltante", async () => {
    const auditId = await linked();
    db.raw.exec(`INSERT INTO points_ledger (id, client_id, delta, description, idempotency_key) VALUES ('gasto-p', 'acc', -150, 'canje', 'redeem:1')`);
    db.raw.exec(`INSERT INTO credit_ledger (id, client_id, delta_cents, motivo, idempotency_key) VALUES ('gasto-c', 'acc', -400000, 'compra', 'debit:1')`);
    assert.equal(one("SELECT total_points AS p FROM clients WHERE id = 'acc'").p, 60);

    const preview = await revert.previewRevert(db, admin, "acc");
    assert.equal(preview.kind, "ready");
    const r = await revert.revertLink(db, admin, auditId);
    assert.deepEqual(r, { kind: "reverted", puntos: 60, saldoCents: 100000, pedidos: 1, faltantePuntos: 110, faltanteSaldoCents: 400000 });

    assert.deepEqual(one("SELECT total_points, credit_cents FROM clients WHERE id = 'acc'"), { total_points: 0, credit_cents: 0 });
    const origins = one("SELECT SUM(total_points) AS p, SUM(credit_cents) AS c FROM clients WHERE id IN ('wa1', 'fd1')");
    assert.deepEqual(origins, { p: 60, c: 100000 });
    assertLedgersMatchTotals();
    const detail = JSON.parse(String(one("SELECT detail FROM audit_log WHERE action = 'cliente.vinculo_revertido'").detail));
    assert.equal(detail.faltante_puntos, 110);
    assert.equal(detail.faltante_saldo_cents, 400000);
    assert.equal(one("SELECT client_id AS c FROM orders WHERE id = 'o-wa'").c, "wa1");
  });
});

describe("deshacer vinculación: doble reversa", () => {
  it("la segunda vez no hace nada", async () => {
    const auditId = await linked();
    assert.equal((await revert.revertLink(db, admin, auditId)).kind, "reverted");
    const snapshot = JSON.stringify(db.raw.prepare("SELECT id, total_points, credit_cents, tier FROM clients ORDER BY id").all());
    assert.deepEqual(await revert.revertLink(db, admin, auditId), { kind: "already_reverted" });
    assert.deepEqual(await revert.previewRevert(db, admin, "acc"), { kind: "already_reverted" });
    assert.equal(JSON.stringify(db.raw.prepare("SELECT id, total_points, credit_cents, tier FROM clients ORDER BY id").all()), snapshot);
    assert.equal(one("SELECT count(*) AS n FROM audit_log WHERE action = 'cliente.vinculo_revertido'").n, 1);
  });

  it("dos reversas a la vez: solo una se aplica", async () => {
    const auditId = await linked();
    const results = await Promise.all([revert.revertLink(db, admin, auditId), revert.revertLink(db, admin, auditId)]);
    assert.equal(results.filter((r) => r.kind === "reverted").length, 1);
    assert.equal(one("SELECT total_points AS p FROM clients WHERE id = 'wa1'").p, 120);
    assertLedgersMatchTotals();
  });

  it("se puede vincular de nuevo después de deshacer", async () => {
    const auditId = await linked();
    await revert.revertLink(db, admin, auditId);
    assert.equal(one("SELECT phone_verified_at AS v FROM clients WHERE id = 'acc'").v, null);
    assert.equal((await revert.previewRevert(db, admin, "acc")).kind, "already_reverted");
  });
});

describe("deshacer vinculación: permisos", () => {
  it("la capa de datos solo acepta al admin", async () => {
    const auditId = await linked();
    for (const actor of [user, actors.anon, actors.rep1, actors.system]) {
      await assert.rejects(revert.revertLink(db, actor, auditId), ForbiddenError);
      await assert.rejects(revert.previewRevert(db, actor, "acc"), ForbiddenError);
    }
    assert.equal(one("SELECT total_points AS p FROM clients WHERE id = 'acc'").p, 210);
  });

  it("la ruta del panel: el cajero no escribe, quien edita Clientes sí, y la ruta pide editar Clientes", () => {
    const cajero = P.staffAccessOf({ staff_role: "cajero" });
    const gerente = P.staffAccessOf({ staff_role: "gerente" });
    const soloVer = P.staffAccessOf({ staff_role: "gerente", permissions: JSON.stringify({ "comunicacion.clientes": "view", "comunicacion.campanas": "view" }) });
    assert.equal(P.evaluateAccess(cajero, "/api/admin/clients/vinculo", "POST").allowed, false);
    assert.equal(P.evaluateAccess(soloVer, "/api/admin/clients/vinculo", "POST").allowed, false);
    assert.equal(P.evaluateAccess(gerente, "/api/admin/clients/vinculo", "POST").allowed, true);
    assert.equal(P.evaluateAccess(P.staffAccessOf({}), "/api/admin/clients/vinculo", "POST").allowed, true);
    const src = readRoute(`${import.meta.dirname}/../src/app/api/admin/clients/vinculo/route.ts`);
    assert.match(src, /guardAdminUser\(req, 10\)/);
    assert.match(src, /levelAtLeast\(access\.permissions\["comunicacion\.clientes"\], "edit"\)/);
  });
});

describe("deshacer vinculación: Fudo y vinculación hacia adelante", () => {
  it("la ficha de Fudo conserva sus datos y su pedido; solo recupera sus puntos", async () => {
    const auditId = await linked();
    await revert.revertLink(db, admin, auditId);
    assert.deepEqual(one("SELECT name, phone, phone_digits, address, source, fudo_customer_id, user_id, phone_verified_at FROM clients WHERE id = 'fd1'"), {
      name: "Ana Fudo", phone: PHONE, phone_digits: TAIL, address: "Calle 1", source: "fudo", fudo_customer_id: 9, user_id: null, phone_verified_at: null,
    });
    assert.equal(one("SELECT client_id AS c FROM orders WHERE id = 'o-fudo'").c, "fd1");
    assert.equal(one("SELECT client_id AS c FROM reviews WHERE id = 'rv-fudo'").c, "fd1");
    assert.deepEqual(one("SELECT name, phone, phone_digits, user_id FROM clients WHERE id = 'wa1'"), { name: "Ana WA", phone: PHONE, phone_digits: TAIL, user_id: null });
    assert.equal(one("SELECT count(*) AS n FROM clients").n, 3);
  });

  it("vinculación hacia adelante (fichas antiguas): no hay nada que devolver, solo se limpia la verificación y se suelta el chat", async () => {
    db.raw.exec(`UPDATE orders SET created_at = '2026-01-01T00:00:00.000Z' WHERE client_id IN ('wa1', 'fd1')`);
    db.raw.exec(`UPDATE points_ledger SET created_at = '2026-01-01T00:00:00.000Z'`);
    db.raw.exec(`UPDATE credit_ledger SET created_at = '2026-01-01T00:00:00.000Z'`);
    const auditId = await linked();
    assert.equal(one("SELECT total_points AS p FROM clients WHERE id = 'acc'").p, 40);
    const r = await revert.revertLink(db, admin, auditId);
    assert.deepEqual(r, { kind: "reverted", puntos: 0, saldoCents: 0, pedidos: 0, faltantePuntos: 0, faltanteSaldoCents: 0 });
    assert.deepEqual(one("SELECT total_points, credit_cents, phone_verified_at FROM clients WHERE id = 'acc'"), { total_points: 40, credit_cents: 0, phone_verified_at: null });
    assert.equal(one("SELECT total_points AS p FROM clients WHERE id = 'wa1'").p, 120);
    assert.equal(one("SELECT client_id AS c FROM wa_conversations WHERE id = 'conv1'").c, null);
    assertLedgersMatchTotals();
  });

  it("una auditoría vieja con varias fichas y sin detalle de origen no se revierte a ciegas", async () => {
    const auditId = await linked();
    const detail = JSON.parse(String(one("SELECT detail FROM audit_log WHERE id = ?", auditId).detail));
    delete detail.mapa;
    db.raw.prepare("UPDATE audit_log SET detail = ? WHERE id = ?").run(JSON.stringify(detail), auditId);
    assert.deepEqual(await revert.revertLink(db, admin, auditId), { kind: "no_detail" });
    assert.equal(one("SELECT total_points AS p FROM clients WHERE id = 'acc'").p, 210);
  });

  it("una auditoría inexistente o de otro tipo da not_found", async () => {
    await linked();
    assert.deepEqual(await revert.revertLink(db, admin, "no-existe"), { kind: "not_found" });
    assert.deepEqual(await revert.previewRevert(db, admin, "acc2"), { kind: "none" });
  });
});
