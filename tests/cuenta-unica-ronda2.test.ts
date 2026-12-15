/**
 * Cuenta única, correcciones de la ronda 2 (Sofía y Mora sobre 2078fe5): número completo, doble confirmación (WhatsApp + portal),
 * desvincular, conversaciones sueltas al cambiar de número o dar de baja, cuentas de Fudo, fichas sin phone_digits, número reciclado,
 * migración sin pisar updated_at y parseo de mensajes en ráfagas.
 */
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createTestDb } from "./helpers/sqlite-d1.ts";

const link = await import("../src/lib/data/client-link.ts");
const code = await import("../src/lib/clients/link-code.ts");
const { updateClient } = await import("../src/lib/data/clients.ts");
const { d1InboundRepo, d1BotRepo } = await import("../workers/whatsapp-bot/src/repo/d1.ts");
const { findVerifiedClientId } = await import("../src/lib/whatsapp/inbound.ts");
const { createFakeClient } = await import("../src/lib/demo/fake-client.ts");
const { executeD1Plan } = await import("../src/lib/data/plan-sql.ts");
const { planExpirations } = await import("../src/lib/credit-expiry.ts");
const { actors } = await import("./helpers/sqlite-d1.ts");

type Plan = Parameters<typeof executeD1Plan>[2];
const SECRET = "secreto-de-prueba";
const T0 = new Date("2026-12-14T15:00:00.000Z");
const at = (ms: number) => () => new Date(T0.getTime() + ms);
const opts = (ms = 0) => ({ secret: SECRET, now: at(ms) });
const PHONE = "5491155551234";
const TAIL = "1155551234";
const FOREIGN = "15551155551234"; // otro país, mismos 10 dígitos finales
const ana = { kind: "cliente", userId: "u-ana" } as const;
const MIN = 60_000;

let db: ReturnType<typeof createTestDb>;
type Row = Record<string, unknown>;
const one = (sql: string, ...p: Array<string | number | null>): Row => ({ ...(db.raw.prepare(sql).get(...p) as Row) });
const fake = () => createFakeClient({ execute: async (plan) => executeD1Plan(db, actors.system, plan as unknown as Plan), getUser: async () => null, signIn: async () => ({ error: { message: "no" } }), signOut: async () => {} });

function seed() {
  db.raw.exec(`INSERT INTO "user" (id, email, role, name, createdAt, updatedAt) VALUES ('u-ana', 'ana.perez@correo.com', 'cliente', 'Ana Pérez', 'x', 'x'), ('u-otra', 'otra@correo.com', 'cliente', 'Otra', 'x', 'x')`);
  db.raw.exec(`INSERT INTO clients (id, user_id, name, phone, phone_digits, total_points, source) VALUES ('acc', 'u-ana', 'Ana Pérez', '+5491100000000', '1100000000', 40, 'app')`);
  db.raw.exec(`INSERT INTO clients (id, user_id, name, phone, phone_digits, source) VALUES ('acc2', 'u-otra', 'Otra', '+5491122222222', '1122222222', 'app')`);
  db.raw.exec(`INSERT INTO clients (id, name, phone, phone_digits, source) VALUES ('wa1', 'Ana WA', '+${PHONE}', '${TAIL}', 'app')`);
  db.raw.exec(`INSERT INTO wa_conversations (id, client_phone, client_id) VALUES ('conv1', '${PHONE}', 'wa1')`);
  db.raw.exec(`INSERT INTO orders (id, client_id, items_desc, total_cents, channel) VALUES ('o-wa', 'wa1', 'Muzza', 100000, 'whatsapp')`);
  db.raw.exec(`INSERT INTO points_ledger (id, client_id, order_id, delta, description, idempotency_key) VALUES ('pl-wa', 'wa1', 'o-wa', 120, 'compra', 'earn:o-wa')`);
  db.raw.exec(`INSERT INTO credit_ledger (id, client_id, delta_cents, motivo, idempotency_key, expires_at) VALUES ('cl-wa', 'wa1', 500000, 'reclamo', 'k-credit', '2027-03-01T00:00:00.000Z')`);
}

beforeEach(() => {
  db = createTestDb();
  seed();
});

const newCode = async (user = ana, ms = 0): Promise<string> => {
  const r = await link.createLinkCode(db, user, opts(ms));
  assert.ok(r.ok, JSON.stringify(r));
  return r.code;
};
/** Código → el bot pregunta → VINCULAR por WhatsApp (todavía no se une nada). */
async function confirmedByWhatsapp(conv = "conv1", user = ana) {
  const c = await newCode(user);
  assert.equal((await link.askLink(db, { conversationId: conv, code: c }, opts(1000))).kind, "asked");
  db.raw.exec(`INSERT INTO wa_messages (id, conversation_id, direction, type, body, created_at) VALUES ('q-${conv}-${Math.random()}', '${conv}', 'out', 'text', 'Para seguir, respondé VINCULAR.', '${new Date(T0.getTime() + 1500).toISOString()}')`);
  return { code: c, answer: await link.answerLink(db, { conversationId: conv, answer: "yes" }, opts(2000)) };
}
async function linked(user = ana) {
  await confirmedByWhatsapp("conv1", user);
  return link.confirmLink(db, user, opts(3000));
}

describe("A1: número completo", () => {
  it("un remitente de otro país con los mismos 10 dígitos finales no puede vincular", async () => {
    db.raw.exec(`INSERT INTO wa_conversations (id, client_phone) VALUES ('convX', '${FOREIGN}')`);
    const r = await link.askLink(db, { conversationId: "convX", code: await newCode() }, opts(10));
    assert.equal(r.kind, "unsupported");
    assert.equal(one("SELECT asked_at AS a FROM client_link_codes").a, null);
  });

  it("las fichas de un número extranjero con la misma cola no se unen, y las de 549 / 54 sí", async () => {
    db.raw.exec(`INSERT INTO clients (id, name, phone, phone_digits) VALUES ('ex1', 'Extranjera', '+${FOREIGN}', '${TAIL}'), ('ar2', 'Sin 9', '+54${TAIL}', '${TAIL}'), ('ar3', 'Local', '11 5555-1234', '${TAIL}')`);
    db.raw.exec(`INSERT INTO points_ledger (id, client_id, delta, description) VALUES ('p-ex', 'ex1', 10, 'x'), ('p-ar2', 'ar2', 20, 'x'), ('p-ar3', 'ar3', 30, 'x')`);
    assert.equal((await linked()).kind, "linked");
    assert.equal(one("SELECT total_points AS p FROM clients WHERE id = 'ex1'").p, 10);
    assert.equal(one("SELECT total_points AS p FROM clients WHERE id = 'acc'").p, 40 + 120 + 20 + 30);
  });

  it("el Worker no resuelve la conversación ni la ficha de la víctima para el número extranjero", async () => {
    await linked();
    const repo = d1InboundRepo(db);
    const conv = await repo.upsertConversation(FOREIGN, "Intruso");
    assert.notEqual(conv.id, "conv1");
    assert.equal(one("SELECT client_id AS c FROM wa_conversations WHERE id = ?", conv.id).c, null);
    assert.equal(await d1BotRepo(db).customerProfile!(FOREIGN), null);
    assert.equal(await findVerifiedClientId(fake(), FOREIGN), null);
    assert.equal(await findVerifiedClientId(fake(), PHONE), "acc");
  });

  it("un extranjero sigue pudiendo tener su ficha propia por su número exacto", async () => {
    db.raw.exec(`INSERT INTO clients (id, name, phone, phone_digits) VALUES ('ex1', 'Extranjera', '+${FOREIGN}', '${TAIL}')`);
    const conv = await d1InboundRepo(db).upsertConversation(FOREIGN, "Ex");
    assert.equal(one("SELECT client_id AS c FROM wa_conversations WHERE id = ?", conv.id).c, "ex1");
  });
});

describe("A2: doble confirmación", () => {
  it("VINCULAR por WhatsApp solo confirma: no mueve nada hasta que el portal confirma", async () => {
    const { answer } = await confirmedByWhatsapp();
    assert.equal(answer.kind, "confirmed");
    assert.match((answer as { reply: string }).reply, /portal/i);
    assert.equal(one("SELECT total_points AS p FROM clients WHERE id = 'wa1'").p, 120);
    assert.equal(one("SELECT phone_verified_at AS v FROM clients WHERE id = 'acc'").v, null);
    assert.notEqual(one("SELECT confirmed_at AS c FROM client_link_codes").c, null);
  });

  it("el texto de la pregunta advierte, enmascara y pide VINCULAR", async () => {
    const r = await link.askLink(db, { conversationId: "conv1", code: await newCode() }, opts(10));
    assert.match(r.reply, /a•••@correo\.com/);
    assert.match(r.reply, /puntos, el saldo y los pedidos/);
    assert.match(r.reply, /respondé NO/);
    assert.match(r.reply, /nunca/i);
    assert.match(r.reply, /VINCULAR/);
  });

  it("el estado del portal muestra el WhatsApp pendiente enmascarado y el POST autenticado une", async () => {
    await confirmedByWhatsapp();
    const status = await link.linkStatus(db, ana, { now: at(4000) });
    assert.equal(status.linked, false);
    assert.equal(status.pending?.phone, PHONE);
    const r = await link.confirmLink(db, ana, opts(5000));
    assert.equal(r.kind, "linked");
    assert.equal(one("SELECT total_points AS p FROM clients WHERE id = 'acc'").p, 160);
    assert.equal((await link.linkStatus(db, ana, { now: at(6000) })).pending, null);
  });

  it("la confirmación del portal vale 30 minutos desde confirmed_at", async () => {
    await confirmedByWhatsapp();
    const late = await link.confirmLink(db, ana, opts(2000 + 30 * MIN + 1));
    assert.equal(late.kind, "expired");
    assert.equal(one("SELECT total_points AS p FROM clients WHERE id = 'wa1'").p, 120);
  });

  it("otra cuenta no puede confirmar el código de esta", async () => {
    await confirmedByWhatsapp();
    const r = await link.confirmLink(db, { kind: "cliente", userId: "u-otra" }, opts(3000));
    assert.equal(r.kind, "none");
    assert.equal(one("SELECT total_points AS p FROM clients WHERE id = 'wa1'").p, 120);
  });

  it("sin confirmación de WhatsApp el portal no une aunque haya un código preguntado", async () => {
    await link.askLink(db, { conversationId: "conv1", code: await newCode() }, opts(10));
    assert.equal((await link.confirmLink(db, ana, opts(20))).kind, "none");
  });

  it("cancelar desde el portal descarta la confirmación", async () => {
    await confirmedByWhatsapp();
    await link.cancelLink(db, ana, opts(3000));
    assert.equal((await link.confirmLink(db, ana, opts(4000))).kind, "none");
    assert.equal(one("SELECT outcome AS o FROM client_link_codes").o, "rejected");
  });

  it("repetir la confirmación no suma dos veces", async () => {
    await linked();
    assert.equal((await link.confirmLink(db, ana, opts(4000))).kind, "none");
    assert.equal(one("SELECT total_points AS p FROM clients WHERE id = 'acc'").p, 160);
  });

  it("B3: si el último mensaje del bot no es la pregunta, VINCULAR no cuenta", async () => {
    const c = await newCode();
    await link.askLink(db, { conversationId: "conv1", code: c }, opts(10));
    db.raw.exec(`INSERT INTO wa_messages (id, conversation_id, direction, type, body, created_at) VALUES ('m1', 'conv1', 'out', 'text', 'tu pedido: ¿confirmás?', '${new Date(T0.getTime() + 20).toISOString()}')`);
    assert.equal(await link.pendingLinkQuestion(db, "conv1", at(30)()), false);
    assert.deepEqual(await link.answerLink(db, { conversationId: "conv1", answer: "yes" }, opts(40)), { kind: "none" });
  });

  it("B3: sin ningún mensaje saliente tampoco hay pregunta pendiente", async () => {
    await link.askLink(db, { conversationId: "conv1", code: await newCode() }, opts(10));
    assert.equal(await link.pendingLinkQuestion(db, "conv1", at(30)()), false);
  });
});

describe("DESVINCULAR y auditoría", () => {
  it("desde el portal: limpia la verificación, suelta las conversaciones y no devuelve los puntos", async () => {
    await linked();
    const r = await link.unlinkAccount(db, ana, opts(5000));
    assert.equal(r.ok, true);
    assert.equal(one("SELECT phone_verified_at AS v FROM clients WHERE id = 'acc'").v, null);
    assert.equal(one("SELECT client_id AS c FROM wa_conversations WHERE id = 'conv1'").c, null);
    assert.equal(one("SELECT total_points AS p FROM clients WHERE id = 'acc'").p, 160);
  });

  it("desde WhatsApp: el comando exacto desvincula la cuenta de ese número y nada más", async () => {
    await linked();
    db.raw.exec(`INSERT INTO wa_conversations (id, client_phone) VALUES ('convOtro', '5491199998888')`);
    assert.equal((await link.unlinkByConversation(db, "convOtro", opts(5000))).kind, "not_linked");
    assert.notEqual(one("SELECT phone_verified_at AS v FROM clients WHERE id = 'acc'").v, null);
    assert.equal((await link.unlinkByConversation(db, "conv1", opts(5000))).kind, "unlinked");
    assert.equal(one("SELECT phone_verified_at AS v FROM clients WHERE id = 'acc'").v, null);
  });

  it("la auditoría guarda ids de asientos y pedidos y totales por ficha de origen, sin datos personales", async () => {
    await linked();
    const detail = String(one("SELECT detail FROM audit_log WHERE action = 'cliente.vinculo_whatsapp'").detail);
    const d = JSON.parse(detail) as { origenes: Array<{ id: string; puntos: number; saldo_cents: number }>; asientos_puntos: string[]; asientos_saldo: string[]; pedidos: string[] };
    assert.deepEqual(d.origenes, [{ id: "wa1", puntos: 120, saldo_cents: 500000 }]);
    assert.deepEqual(d.asientos_puntos, ["pl-wa"]);
    assert.deepEqual(d.asientos_saldo, ["cl-wa"]);
    assert.deepEqual(d.pedidos, ["o-wa"]);
    assert.doesNotMatch(detail, /Ana|correo|5491155551234/);
  });

  it("con otro WhatsApp ya verificado hay que desvincular antes", async () => {
    await linked();
    assert.deepEqual(await link.createLinkCode(db, ana, opts(6000)), { ok: false, reason: "already_linked" });
  });
});

describe("A3: conversaciones sueltas", () => {
  it("cambiar el teléfono de la cuenta suelta sus conversaciones", async () => {
    await linked();
    assert.equal(await updateClient(db, ana, "acc", { phone: "11 4444-9999" }), true);
    assert.equal(one("SELECT phone_verified_at AS v FROM clients WHERE id = 'acc'").v, null);
    assert.equal(one("SELECT client_id AS c FROM wa_conversations WHERE id = 'conv1'").c, null);
  });

  it("dar de baja la cuenta suelta las conversaciones y marca la ficha cerrada", async () => {
    await linked();
    db.raw.exec(`DELETE FROM "user" WHERE id = 'u-ana'`);
    assert.equal(one("SELECT client_id AS c FROM wa_conversations WHERE id = 'conv1'").c, null);
    const row = one("SELECT user_id, phone_verified_at, account_closed_at FROM clients WHERE id = 'acc'");
    assert.equal(row.user_id, null);
    assert.equal(row.phone_verified_at, null);
    assert.notEqual(row.account_closed_at, null);
  });

  it("una ficha de una cuenta dada de baja no vuelve a encontrarse por teléfono ni es origen", async () => {
    db.raw.exec(`UPDATE clients SET phone = '+5491177776666', phone_digits = '1177776666' WHERE id = 'acc'`);
    db.raw.exec(`DELETE FROM "user" WHERE id = 'u-otra'`);
    db.raw.exec(`UPDATE clients SET phone = '+${PHONE}', phone_digits = '${TAIL}' WHERE id = 'acc2'`);
    db.raw.exec(`INSERT INTO points_ledger (id, client_id, delta, description) VALUES ('p-cerrada', 'acc2', 15, 'x')`);
    db.raw.exec(`DELETE FROM wa_conversations`);
    const conv = await d1InboundRepo(db).upsertConversation(PHONE, "Ana");
    assert.equal(one("SELECT client_id AS c FROM wa_conversations WHERE id = ?", conv.id).c, "wa1");
    db.raw.exec(`UPDATE wa_conversations SET id = 'conv1' WHERE id = '${conv.id}'`);
    assert.equal((await linked()).kind, "linked");
    assert.equal(one("SELECT total_points AS p FROM clients WHERE id = 'acc2'").p, 15);
  });
});

describe("cuentas con fudo_customer_id", () => {
  beforeEach(() => {
    db.raw.exec(`UPDATE clients SET fudo_customer_id = 77, address = 'Calle 9' WHERE id = 'acc'`);
  });

  it("si el teléfono probado coincide con el de la cuenta, se vincula sin tocar teléfono, nombre ni dirección", async () => {
    db.raw.exec(`UPDATE clients SET phone = '11 5555-1234', phone_digits = '${TAIL}' WHERE id = 'acc'`);
    assert.equal((await linked()).kind, "linked");
    assert.deepEqual(one("SELECT name, phone, address, fudo_customer_id AS f, phone_digits AS d FROM clients WHERE id = 'acc'"), {
      name: "Ana Pérez", phone: "11 5555-1234", address: "Calle 9", f: 77, d: TAIL,
    });
    assert.notEqual(one("SELECT phone_verified_at AS v FROM clients WHERE id = 'acc'").v, null);
  });

  it("si no coincide, el bot rechaza en la pregunta con un mensaje definitivo y gasta el código", async () => {
    const c = await newCode();
    const r = await link.askLink(db, { conversationId: "conv1", code: c }, opts(10));
    assert.equal(r.kind, "fudo_mismatch");
    assert.match(r.reply, /Escribile al local/);
    assert.doesNotMatch(r.reply, /en un rato/);
    assert.notEqual(one("SELECT used_at AS u FROM client_link_codes").u, null);
  });
});

describe("fichas sin phone_digits y número reciclado", () => {
  it("una ficha con phone_digits NULL del mismo número se une", async () => {
    db.raw.exec(`INSERT INTO clients (id, name, phone, phone_digits) VALUES ('nul', 'Sin digits', '+54 9 11 5555-1234', NULL)`);
    db.raw.exec(`INSERT INTO points_ledger (id, client_id, delta, description) VALUES ('p-nul', 'nul', 7, 'x')`);
    assert.equal((await linked()).kind, "linked");
    assert.equal(one("SELECT total_points AS p FROM clients WHERE id = 'nul'").p, 0);
    assert.equal(one("SELECT total_points AS p FROM clients WHERE id = 'acc'").p, 40 + 120 + 7);
  });

  it("ensureClientForConversation guarda phone_digits en las altas nuevas", async () => {
    const { ensureClientForConversation } = await import("../src/lib/whatsapp/clients.ts");
    db.raw.exec(`INSERT INTO wa_conversations (id, client_phone, contact_name) VALUES ('convN', '5491166660000', 'Nuevo')`);
    const conv = one("SELECT * FROM wa_conversations WHERE id = 'convN'");
    const id = await ensureClientForConversation(fake(), conv as never);
    assert.equal(one("SELECT phone_digits AS d FROM clients WHERE id = ?", id).d, "1166660000");
  });

  it("una ficha inactiva hace más de 180 días no se mueve: se vincula hacia adelante y queda en la auditoría", async () => {
    db.raw.exec(`UPDATE orders SET created_at = '2026-01-01T00:00:00.000Z' WHERE id = 'o-wa'`);
    db.raw.exec(`UPDATE points_ledger SET created_at = '2026-01-01T00:00:00.000Z' WHERE id = 'pl-wa'`);
    db.raw.exec(`UPDATE credit_ledger SET created_at = '2026-01-01T00:00:00.000Z' WHERE id = 'cl-wa'`);
    const r = await linked();
    assert.equal(r.kind, "linked");
    assert.equal((r as { skippedOld?: number }).skippedOld, 1);
    assert.equal(one("SELECT total_points AS p FROM clients WHERE id = 'wa1'").p, 120);
    assert.equal(one("SELECT client_id AS c FROM orders WHERE id = 'o-wa'").c, "wa1");
    assert.equal(one("SELECT total_points AS p FROM clients WHERE id = 'acc'").p, 40);
    assert.notEqual(one("SELECT phone_verified_at AS v FROM clients WHERE id = 'acc'").v, null);
    assert.equal(one("SELECT client_id AS c FROM wa_conversations WHERE id = 'conv1'").c, "acc");
    assert.deepEqual((JSON.parse(String(one("SELECT detail FROM audit_log").detail)) as { antiguas: string[] }).antiguas, ["wa1"]);
  });

  it("la constante es una sola: 180 días", () => {
    assert.equal(code.LINK_STALE_DAYS, 180);
  });

  it("el nivel de la ficha de origen se recalcula", async () => {
    db.raw.exec(`UPDATE clients SET total_points = 200, tier = 'Plata' WHERE id = 'wa1'`);
    await linked();
    assert.equal(one("SELECT tier AS t FROM clients WHERE id = 'wa1'").t, "Bronce");
  });
});

describe("migración", () => {
  it("el backfill del número de cliente no pisa updated_at", async () => {
    const { readFileSync } = await import("node:fs");
    const text = readFileSync(new URL("../d1/migrations/0046_cuenta_unica.sql", import.meta.url), "utf8");
    assert.match(text, /DROP TRIGGER IF EXISTS clients_updated_at;[\s\S]*UPDATE clients SET client_number[\s\S]*CREATE TRIGGER clients_updated_at/);
    // Con fichas viejas, aplicar el script entero deja updated_at como estaba.
    const old = createTestDb();
    old.raw.exec(`DROP TRIGGER user_before_delete_keep_client; DROP TRIGGER clients_assign_number; DROP TRIGGER clients_assign_number_on_real;
      DROP INDEX clients_phone_verified_uidx; DROP INDEX clients_client_number_uidx;
      ALTER TABLE clients DROP COLUMN phone_verified_at; ALTER TABLE clients DROP COLUMN client_number; ALTER TABLE clients DROP COLUMN account_closed_at;
      DROP TABLE client_link_codes; DROP TABLE client_link_attempts; DROP TABLE client_number_counter;`);
    old.raw.exec(`INSERT INTO clients (id, name, updated_at) VALUES ('viejo', 'Viejo', '2020-01-01T00:00:00.000Z')`);
    old.raw.exec(text);
    assert.equal((old.raw.prepare("SELECT updated_at AS u FROM clients WHERE id = 'viejo'").get() as { u: string }).u, "2020-01-01T00:00:00.000Z");
    assert.equal((old.raw.prepare("SELECT client_number AS n FROM clients WHERE id = 'viejo'").get() as { n: number }).n >= 1, true);
  });

  it("el trigger de updated_at sigue existiendo tras la migración", () => {
    const t = one("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'clients_updated_at'");
    assert.equal(t.name, "clients_updated_at");
  });
});

describe("mensajes: ráfagas y audios", () => {
  it("detecta el código por línea y con el prefijo [audio]", () => {
    assert.deepEqual(code.parseLinkIntent("hola\nVincular mi cuenta: ABCD2345"), { kind: "code", code: "ABCD2345" });
    assert.deepEqual(code.parseLinkIntent("[audio] Vincular mi cuenta: ABCD2345"), { kind: "code", code: "ABCD2345" });
  });

  it("las respuestas repetidas se colapsan y [audio] se quita", () => {
    assert.deepEqual(code.parseLinkIntent("VINCULAR\nVINCULAR"), { kind: "answer", answer: "yes" });
    assert.deepEqual(code.parseLinkIntent("[audio] vincular"), { kind: "answer", answer: "yes" });
    assert.deepEqual(code.parseLinkIntent("no\nno"), { kind: "answer", answer: "no" });
  });

  it("NO gana ante una mezcla; un SÍ suelto es solo un recordatorio; el resto no es de la vinculación", () => {
    assert.deepEqual(code.parseLinkIntent("vincular\nno"), { kind: "answer", answer: "no" });
    assert.deepEqual(code.parseLinkIntent("Sí"), { kind: "answer", answer: "soft" });
    assert.equal(code.parseLinkIntent("si quiero dos muzzas"), null);
    assert.equal(code.parseLinkIntent("vincular\nquiero una pizza"), null);
  });

  it("DESVINCULAR solo como comando exacto", () => {
    assert.deepEqual(code.parseLinkIntent("DESVINCULAR"), { kind: "unlink" });
    assert.deepEqual(code.parseLinkIntent("desvincular\ndesvincular"), { kind: "unlink" });
    assert.equal(code.parseLinkIntent("quiero desvincular mi cuenta"), null);
    assert.equal(code.parseLinkIntent("desvincular\nvincular"), null);
  });

  it("la marca de la pregunta pendiente no se confunde con DESVINCULAR", () => {
    assert.equal(code.isLinkQuestionBody("Para seguir, respondé VINCULAR."), true);
    assert.equal(code.isLinkQuestionBody("Para quitarlo escribí DESVINCULAR"), false);
  });
});

describe("B2: secreto y tolerancia", () => {
  it("linkSecret falla cerrado sin BETTER_AUTH_SECRET o con uno corto", async () => {
    const { linkSecret } = await import("../src/lib/data/client-link-app.ts");
    const saved = process.env.BETTER_AUTH_SECRET;
    try {
      delete process.env.BETTER_AUTH_SECRET;
      assert.throws(() => linkSecret(), /BETTER_AUTH_SECRET/);
      process.env.BETTER_AUTH_SECRET = "corto";
      assert.throws(() => linkSecret(), /BETTER_AUTH_SECRET/);
      process.env.BETTER_AUTH_SECRET = "x".repeat(40);
      assert.equal(linkSecret(), "x".repeat(40));
    } finally {
      if (saved === undefined) delete process.env.BETTER_AUTH_SECRET;
      else process.env.BETTER_AUTH_SECRET = saved;
    }
  });

  it("solo el esquema que falta se tolera: un error cualquiera se propaga", async () => {
    const broken = { ...db, prepare: () => { throw new Error("disco lleno"); } } as unknown as typeof db;
    await assert.rejects(() => link.linkStatus(broken, ana), /disco lleno/);
    assert.equal(code.isMissingLinkSchema(new Error("no such column: confirmed_at")), true);
  });
});

describe("Mora 9: vencimiento tras unir", () => {
  it("la suma de los vencimientos planeados no supera el saldo", () => {
    const rows = [
      { id: "a", delta_cents: 1000, motivo: "x", idempotency_key: "ka", created_at: "2026-01-01T00:00:00.000Z", expires_at: "2026-02-01T00:00:00.000Z" },
      { id: "b", delta_cents: 1000, motivo: "x", idempotency_key: "kb", created_at: "2026-01-02T00:00:00.000Z", expires_at: "2026-02-02T00:00:00.000Z" },
      // Un asiento 'vencido' de otra ficha apunta a un lote ya consumido: el remanente calculado queda por encima del saldo real.
      { id: "c", delta_cents: -1500, motivo: "compra", idempotency_key: "kc", created_at: "2026-01-10T00:00:00.000Z", expires_at: null },
      { id: "d", delta_cents: -1000, motivo: "vencido", idempotency_key: "vence:a", created_at: "2026-02-05T00:00:00.000Z", expires_at: null },
    ];
    const balance = rows.reduce((s, r) => s + r.delta_cents, 0);
    const planned = planExpirations(rows, "2026-03-01T00:00:00.000Z").reduce((s, e) => s + e.amountCents, 0);
    assert.ok(planned <= Math.max(0, balance), `planeado ${planned} > saldo ${balance}`);
  });
});

describe("aviso al titular por mail", () => {
  it("el mail dice el WhatsApp enmascarado y cómo desvincular, sin el número entero", async () => {
    const { buildLinkedEmail } = await import("../src/lib/auth/link-email.ts");
    const mail = buildLinkedEmail("•••• 1234", "https://pedidos.example/cliente/perfil");
    assert.match(mail.text, /•••• 1234/);
    assert.match(mail.text, /DESVINCULAR/);
    assert.doesNotMatch(mail.text + mail.html, /5491155551234/);
  });

  it("si el mail falla, la unión no se rompe: la ruta lo atrapa y sigue", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("../src/app/api/client/whatsapp-link/route.ts", import.meta.url), "utf8");
    assert.match(source, /sendWhatsappLinkedMail\([\s\S]*?\)\.catch\(/);
    assert.match(source, /LinkSecretError/);
  });
});
