/**
 * Campaña «Invitar a crear su cuenta» sobre D1 real (node:sqlite) y con Meta simulado: audiencia leída completa, lista congelada,
 * envío en tandas idempotente (reclamo atómico, una invitación por teléfono), frenar, límite de tasa, envío sin confirmar,
 * resultado («Se registraron»), permiso del admin (la BAJA no se reactiva) y borrado del titular. Nunca se llama a Meta.
 */
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import "./helpers/alias.ts";
import { createTestDb, actors } from "./helpers/sqlite-d1.ts";
import { executeD1Plan, type Plan } from "../src/lib/data/plan-sql.ts";

const { createFakeClient } = await import("../src/lib/demo/fake-client.ts");
const audience = await import("../src/lib/whatsapp/invite-audience.ts");
const invite = await import("../src/lib/whatsapp/invite-campaign.ts");
const consent = await import("../src/lib/whatsapp/invite-consent.ts");
const { WhatsAppApiError } = await import("../src/lib/whatsapp/client.ts");
const { createAuth } = await import("../src/lib/data/auth.ts");
const { deleteOwnAccount } = await import("../src/lib/data/data-deletion.ts");

let sqlite: ReturnType<typeof createTestDb>;
let db: ReturnType<typeof createFakeClient>;
let failRead: ((plan: { table: string }) => boolean) | null = null;

beforeEach(() => {
  sqlite = createTestDb();
  failRead = null;
  db = createFakeClient({
    execute: async (plan) => {
      if (failRead?.(plan as unknown as { table: string })) return { data: null, error: { message: "la base no responde", code: "XX000" }, count: null };
      return executeD1Plan(sqlite, actors.system, plan as unknown as Plan);
    },
    getUser: async () => null,
    signIn: async () => ({ error: { message: "no" } }),
    signOut: async () => {},
  });
});

const phone = (n: number) => `+54 9 11 5555-${String(n).padStart(4, "0")}`;
let seq = 0;
/** Ficha de cliente de la base (Fudo): por defecto con permiso y sin cuenta. */
function client(n: number, over: { optIn?: boolean; baja?: boolean; user?: string; name?: string; phone?: string } = {}): string {
  const id = `c${n}-${++seq}`;
  const p = over.phone ?? phone(n);
  sqlite.raw.prepare(`INSERT INTO clients (id, user_id, name, phone, phone_digits, wa_marketing_opt_in, unsubscribed_at, source) VALUES (?, ?, ?, ?, ?, ?, ?, 'fudo')`)
    .run(id, over.user ?? null, over.name ?? `Cliente ${n}`, p, p.replace(/\D/g, "").slice(-10), over.optIn === false ? 0 : 1, over.baja ? "2026-12-01T00:00:00.000Z" : null);
  return id;
}
const user = (id: string) => sqlite.raw.prepare(`INSERT INTO "user" (id, email, role, createdAt, updatedAt) VALUES (?, ?, 'cliente', 'x', 'x')`).run(id, `${id}@example.test`);

const APPROVED = [{ name: "invitacion_portal", status: "APPROVED", category: "MARKETING", language: "es_AR" }];
interface Sent { to: string; params: readonly string[]; header?: string }
function meta(opts: { onSend?: (n: number, to: string) => Promise<void> | void } = {}) {
  const sent: Sent[] = [];
  return {
    sent,
    wa: {
      listTemplates: async () => APPROVED,
      sendTemplate: async (to: string, _name: string, _lang: string, params: readonly string[] = [], header?: string) => {
        await opts.onSend?.(sent.length + 1, to);
        sent.push({ to, params, header });
        return `wamid.${sent.length}`;
      },
    },
  };
}
const rows = (campaign: string) => sqlite.raw.prepare(`SELECT phone_digits AS k, status, error_code AS err FROM wa_campaign_recipients WHERE campaign_id = ? ORDER BY phone_digits`).all(campaign) as Array<{ k: string; status: string; err: string | null }>;
const invitesLeft = () => (sqlite.raw.prepare(`SELECT COUNT(*) AS n FROM wa_invites`).get() as { n: number }).n;

describe("audiencia leída de la base", () => {
  it("lee TODAS las fichas (1.700, sin tope silencioso) y arma una lista sin repetidos", async () => {
    const stmt = sqlite.raw.prepare(`INSERT INTO clients (id, name, phone, phone_digits, wa_marketing_opt_in) VALUES (?, ?, ?, ?, 1)`);
    for (let i = 0; i < 1700; i++) {
      const digits = `11${String(60000000 + i)}`;
      stmt.run(`bulk-${i}`, `Cliente ${i}`, `+54 9 ${digits}`, digits);
    }
    const a = await audience.loadInviteAudience(db as never);
    assert.equal(a.recipients.length, 1700);
    assert.equal(new Set(a.recipients.map((r) => r.key)).size, 1700);
  });

  it("falla cerrado: si una lectura da error no hay lista", async () => {
    client(1);
    failRead = (plan) => plan.table === "wa_invites";
    await assert.rejects(() => audience.loadInviteAudience(db as never), /No se pudo armar la lista/);
    failRead = (plan) => plan.table === "clients";
    await assert.rejects(() => invite.createInviteCampaign(db as never), /No se pudo armar la lista/);
    assert.equal((sqlite.raw.prepare(`SELECT COUNT(*) AS n FROM wa_campaigns`).get() as { n: number }).n, 0);
  });

  it("cuenta el desglose sobre los clientes sin cuenta", async () => {
    user("u1");
    client(1);
    client(2, { optIn: false });
    client(3, { user: "u1" });
    client(3, { phone: "011 5555-0003" });
    client(4, { baja: true, optIn: false });
    client(5, { phone: "5555-1234" });
    const a = await audience.loadInviteAudience(db as never);
    assert.equal(a.recipients.length, 1);
    assert.deepEqual({ ...a.excluded }, { con_cuenta: 1, baja: 1, sin_permiso: 1, telefono: 1, ya_invitado: 0, duplicado: 0 });
  });
});

describe("crear la campaña", () => {
  it("congela la lista y la limita a 200 por campaña", async () => {
    const stmt = sqlite.raw.prepare(`INSERT INTO clients (id, name, phone, phone_digits, wa_marketing_opt_in) VALUES (?, ?, ?, ?, 1)`);
    for (let i = 0; i < 230; i++) {
      const d = `11${String(60000000 + i)}`;
      stmt.run(`b-${i}`, `Cliente ${i}`, d, d);
    }
    const created = await invite.createInviteCampaign(db as never);
    assert.deepEqual({ recipients: created?.recipients, eligible: created?.eligible }, { recipients: 200, eligible: 230 });
    const c = sqlite.raw.prepare(`SELECT kind, status, recipients FROM wa_campaigns WHERE id = ?`).get(created!.id) as Record<string, unknown>;
    assert.deepEqual({ ...c }, { kind: "invite", status: "sending", recipients: 200 });
    assert.equal(rows(created!.id).length, 200);
  });

  it("sin nadie con permiso no crea nada", async () => {
    client(1, { optIn: false });
    assert.equal(await invite.createInviteCampaign(db as never), null);
  });
});

describe("envío en tandas", () => {
  it("manda a cada uno con su nombre y la imagen, deja el wamid y cierra la campaña", async () => {
    client(1, { name: "PRUEBA · Ana Gómez" });
    client(2, { name: "" });
    const created = (await invite.createInviteCampaign(db as never))!;
    const m = meta();
    const r = await invite.runInviteBatch(db as never, created.id, m.wa as never);
    assert.equal(r.state, "done");
    assert.deepEqual(r.counts, { total: 1, sent: 1, failed: 0, unconfirmed: 0, skipped: 0, pending: 0 });
    assert.equal(m.sent[0]!.header, "https://pedidos.la-gambeta.com/brand/whatsapp-invitacion.png");
    assert.equal(m.sent[0]!.to, "5491155550002");
    assert.deepEqual(m.sent[0]!.params, ["cliente"], "sin primer nombre usable va un respaldo, nunca «Hola ,»");
    const campaign = sqlite.raw.prepare(`SELECT status, sent, failed FROM wa_campaigns WHERE id = ?`).get(created.id) as Record<string, unknown>;
    assert.deepEqual({ ...campaign }, { status: "done", sent: 1, failed: 0 });
  });

  it("va de a 20: una tanda por pedido", async () => {
    for (let i = 1; i <= 25; i++) client(i);
    const created = (await invite.createInviteCampaign(db as never))!;
    const m = meta();
    const first = await invite.runInviteBatch(db as never, created.id, m.wa as never);
    assert.equal(first.state, "running");
    assert.equal(first.counts.sent, 20);
    assert.equal(first.counts.pending, 5);
    const second = await invite.runInviteBatch(db as never, created.id, m.wa as never);
    assert.equal(second.state, "done");
    assert.equal(m.sent.length, 25);
  });

  it("dos pestañas a la vez (o un reintento) nunca mandan dos veces al mismo teléfono", async () => {
    for (let i = 1; i <= 30; i++) client(i);
    const created = (await invite.createInviteCampaign(db as never))!;
    const m = meta({ onSend: () => new Promise((resolve) => setImmediate(resolve)) });
    await Promise.all([
      invite.runInviteBatch(db as never, created.id, m.wa as never),
      invite.runInviteBatch(db as never, created.id, m.wa as never),
      invite.runInviteBatch(db as never, created.id, m.wa as never),
    ]);
    while ((await invite.runInviteBatch(db as never, created.id, m.wa as never)).state === "running") { /* hasta terminar */ }
    const tos = m.sent.map((s) => s.to);
    assert.equal(tos.length, 30);
    assert.equal(new Set(tos).size, 30, "ningún teléfono recibió dos mensajes");
  });

  it("una sola invitación por teléfono entre campañas: la base lo garantiza y la segunda campaña lo saltea", async () => {
    const id = client(1);
    const first = (await invite.createInviteCampaign(db as never))!;
    const m = meta();
    await invite.runInviteBatch(db as never, first.id, m.wa as never);
    assert.throws(() => sqlite.raw.prepare(`INSERT INTO wa_invites (phone_digits, campaign_id) VALUES ('1155550001', ?)`).run(first.id), /UNIQUE/);

    // Otra campaña con el mismo teléfono (por ejemplo armada a mano o por una carrera) no manda de nuevo.
    sqlite.raw.prepare(`INSERT INTO wa_campaigns (id, name, segment, message, kind, recipients) VALUES ('camp-2', 'Otra', '{"kind":"invite"}', 'x', 'invite', 1)`).run();
    sqlite.raw.prepare(`INSERT INTO wa_campaign_recipients (campaign_id, client_id, phone_digits) VALUES ('camp-2', ?, '1155550001')`).run(id);
    const r = await invite.runInviteBatch(db as never, "camp-2", m.wa as never);
    assert.equal(m.sent.length, 1);
    assert.equal(r.counts.skipped, 1);
    assert.equal(rows("camp-2")[0]!.err, "ya_invitado");
    assert.equal(await invite.createInviteCampaign(db as never), null, "ya invitados no vuelven a entrar a una campaña nueva");
  });

  it("frenar a mitad: el servidor lo respeta entre un mensaje y el siguiente, y «Continuar» retoma sin repetir", async () => {
    for (let i = 1; i <= 6; i++) client(i);
    const created = (await invite.createInviteCampaign(db as never))!;
    const m = meta({ onSend: async (n) => { if (n === 3) await invite.setInviteStopped(db as never, created.id, true); } });
    const r = await invite.runInviteBatch(db as never, created.id, m.wa as never);
    assert.equal(r.state, "stopped");
    assert.equal(r.stopReason, "manual");
    assert.equal(m.sent.length, 3, "se envió el que estaba en curso y no el siguiente");
    assert.equal(r.counts.pending, 3);
    assert.equal((await invite.runInviteBatch(db as never, created.id, m.wa as never)).state, "stopped");
    assert.equal(m.sent.length, 3, "frenada no manda nada");
    assert.equal(await invite.setInviteStopped(db as never, created.id, false), true);
    const after = await invite.runInviteBatch(db as never, created.id, m.wa as never);
    assert.equal(after.state, "done");
    assert.equal(new Set(m.sent.map((s) => s.to)).size, 6);
  });

  it("si el proceso muere entre el reclamo y la respuesta queda «sin confirmar» y NO se reenvía", async () => {
    for (let i = 1; i <= 3; i++) client(i);
    const created = (await invite.createInviteCampaign(db as never))!;
    let calls = 0;
    const m = meta({ onSend: () => { calls += 1; if (calls === 2) throw new TypeError("fetch failed"); } });
    const r = await invite.runInviteBatch(db as never, created.id, m.wa as never);
    assert.equal(r.state, "stopped");
    assert.equal(r.stopReason, "sin_confirmar");
    assert.equal(r.counts.unconfirmed, 1);
    const stuck = rows(created.id).find((x) => x.status === "sending")!;
    assert.equal(stuck.err, "sin_respuesta");
    await invite.setInviteStopped(db as never, created.id, false);
    await invite.runInviteBatch(db as never, created.id, m.wa as never);
    assert.equal(m.sent.length, 2, "el sin confirmar no se reenvió");
    assert.equal(rows(created.id).find((x) => x.k === stuck.k)!.status, "sending");
    assert.ok(sqlite.raw.prepare(`SELECT 1 FROM wa_invites WHERE phone_digits = ?`).get(stuck.k), "su reserva sigue: nadie más puede invitarlo");
  });

  it("límite de tasa: se frena con aviso, la persona vuelve a pendiente, se libera su reserva y se puede reintentar", async () => {
    for (let i = 1; i <= 3; i++) client(i);
    const created = (await invite.createInviteCampaign(db as never))!;
    let limited = true;
    const m = meta({ onSend: (n) => { if (n === 2 && limited) throw new WhatsAppApiError(429, "Too many", 130429); } });
    const r = await invite.runInviteBatch(db as never, created.id, m.wa as never);
    assert.deepEqual([r.state, r.stopReason, r.counts.sent, r.counts.pending], ["stopped", "limite", 1, 2]);
    assert.equal(invitesLeft(), 1, "solo queda la reserva de la que sí salió");
    assert.equal(rows(created.id).filter((x) => x.err === "meta_130429").length, 1);
    limited = false;
    await invite.setInviteStopped(db as never, created.id, false);
    const after = await invite.runInviteBatch(db as never, created.id, m.wa as never);
    assert.equal(after.state, "done");
    assert.equal(m.sent.length, 3);
  });

  it("error de cuenta/plantilla/token frena la campaña; un rechazo definitivo de una persona la marca fallida y sigue", async () => {
    for (let i = 1; i <= 3; i++) client(i);
    const created = (await invite.createInviteCampaign(db as never))!;
    let attempts = 0;
    const m = meta({ onSend: () => { attempts += 1; if (attempts === 1) throw new WhatsAppApiError(400, "no es WhatsApp", 131026); } });
    const r = await invite.runInviteBatch(db as never, created.id, m.wa as never);
    assert.equal(r.state, "done");
    assert.deepEqual([r.counts.failed, r.counts.sent], [1, 2]);
    assert.equal(invitesLeft(), 3, "el rechazo definitivo conserva la reserva: no se insiste");

    for (let i = 11; i <= 12; i++) client(i);
    const second = (await invite.createInviteCampaign(db as never))!;
    const bad = meta({ onSend: () => { throw new WhatsAppApiError(401, "token", 190); } });
    const stopped = await invite.runInviteBatch(db as never, second.id, bad.wa as never);
    assert.deepEqual([stopped.state, stopped.stopReason, stopped.counts.pending], ["stopped", "cuenta", 2]);
  });

  it("sin plantilla aprobada no sale nada", async () => {
    client(1);
    const created = (await invite.createInviteCampaign(db as never))!;
    const m = meta();
    const r = await invite.runInviteBatch(db as never, created.id, { ...m.wa, listTemplates: async () => [{ ...APPROVED[0]!, status: "PAUSED" }] } as never);
    assert.deepEqual([r.state, r.stopReason, m.sent.length], ["stopped", "plantilla", 0]);
  });

  it("justo antes de enviar se revisa de nuevo: permiso, baja y cuenta creada después de armar la lista", async () => {
    const sinPermiso = client(1);
    const baja = client(2);
    const conCuenta = client(3);
    const baja2 = client(4);
    client(5);
    const created = (await invite.createInviteCampaign(db as never))!;
    sqlite.raw.prepare(`UPDATE clients SET wa_marketing_opt_in = 0 WHERE id = ?`).run(sinPermiso);
    sqlite.raw.prepare(`UPDATE clients SET unsubscribed_at = '2026-12-02T00:00:00.000Z' WHERE id = ?`).run(baja);
    user("u-nuevo");
    sqlite.raw.prepare(`INSERT INTO clients (id, user_id, name, phone, phone_digits) VALUES ('registro', 'u-nuevo', 'Nueva cuenta', ?, ?)`).run(phone(3), "1155550003");
    // Otra ficha con el mismo teléfono que pidió BAJA también lo saca.
    sqlite.raw.prepare(`INSERT INTO clients (id, name, phone, phone_digits, unsubscribed_at) VALUES ('hermana', 'Hermana', ?, '1155550004', '2026-12-02T00:00:00.000Z')`).run(phone(4));
    void conCuenta; void baja2;
    const m = meta();
    const r = await invite.runInviteBatch(db as never, created.id, m.wa as never);
    assert.deepEqual(m.sent.map((s) => s.to), ["5491155550005"]);
    assert.equal(r.counts.skipped, 4);
    assert.deepEqual(rows(created.id).map((x) => x.err).filter(Boolean).sort(), ["baja", "baja", "con_cuenta", "sin_permiso"]);
    assert.equal(invitesLeft(), 1, "los salteados no reservan teléfono");
  });
});

describe("resultado y «Se registraron»", () => {
  it("cuenta enviados, fallidos, sin confirmar, pendientes y los teléfonos que hoy tienen cuenta creada después del envío", async () => {
    for (let i = 1; i <= 3; i++) client(i);
    const created = (await invite.createInviteCampaign(db as never))!;
    const m = meta();
    await invite.runInviteBatch(db as never, created.id, m.wa as never);
    user("u-reg");
    sqlite.raw.prepare(`INSERT INTO clients (id, user_id, name, phone, phone_digits, created_at) VALUES ('reg', 'u-reg', 'Se registró', ?, '1155550002', '2999-01-01T00:00:00.000Z')`).run(phone(2));
    user("u-vieja");
    sqlite.raw.prepare(`INSERT INTO clients (id, user_id, name, phone, phone_digits, created_at) VALUES ('vieja', 'u-vieja', 'Ya existía', ?, '1155550003', '2020-01-01T00:00:00.000Z')`).run(phone(3));
    const result = (await invite.inviteResults(db as never, [created.id])).get(created.id)!;
    assert.deepEqual({ ...result }, { total: 3, sent: 3, failed: 0, unconfirmed: 0, skipped: 0, pending: 0, registered: 1 });
  });
});

describe("permiso en la ficha", () => {
  it("marca el permiso con fecha y quién lo marcó, y lo saca limpiando ambos", async () => {
    const id = client(1, { optIn: false });
    const when = new Date("2026-12-13T12:00:00.000Z");
    assert.deepEqual(await consent.setConsent(db as never, id, true, "admin-1", when), { ok: true, optedIn: true });
    const row = () => sqlite.raw.prepare(`SELECT wa_marketing_opt_in AS o, wa_opt_in_at AS at, wa_opt_in_by AS by FROM clients WHERE id = ?`).get(id);
    assert.deepEqual({ ...(row() as object) }, { o: 1, at: when.toISOString(), by: "admin-1" });
    assert.deepEqual(await consent.setConsent(db as never, id, false, "admin-1"), { ok: true, optedIn: false });
    assert.deepEqual({ ...(row() as object) }, { o: 0, at: null, by: null });
  });

  it("el admin NO puede reactivar a quien respondió BAJA ni a otra ficha con su teléfono", async () => {
    const baja = client(1, { baja: true, optIn: false });
    const hermana = client(1, { optIn: false });
    assert.deepEqual(await consent.setConsent(db as never, baja, true, "admin-1"), { ok: false, reason: "baja" });
    assert.deepEqual(await consent.setConsent(db as never, hermana, true, "admin-1"), { ok: false, reason: "baja" });
    assert.equal((sqlite.raw.prepare(`SELECT wa_marketing_opt_in AS o FROM clients WHERE id = ?`).get(baja) as { o: number }).o, 0);
    assert.deepEqual(await consent.setConsent(db as never, "no-existe", true, "admin-1"), { ok: false, reason: "no_existe" });
  });

  it("sigue andando si la migración 0045 todavía no está aplicada (guarda solo el permiso)", async () => {
    const id = client(1, { optIn: false });
    sqlite.raw.exec(`ALTER TABLE clients DROP COLUMN wa_opt_in_at; ALTER TABLE clients DROP COLUMN wa_opt_in_by;`);
    assert.deepEqual(await consent.setConsent(db as never, id, true, "admin-1"), { ok: true, optedIn: true });
    assert.equal((sqlite.raw.prepare(`SELECT wa_marketing_opt_in AS o FROM clients WHERE id = ?`).get(id) as { o: number }).o, 1);
  });

  it("la búsqueda pide 3 caracteres, no toma comodines y marca baja, cuenta y teléfono", async () => {
    client(1, { name: "Marta Pérez" });
    client(2, { name: "Marta Baja", baja: true, optIn: false });
    assert.deepEqual(await consent.searchConsentClients(db as never, "ma"), []);
    assert.deepEqual(await consent.searchConsentClients(db as never, "%%%"), []);
    const found = await consent.searchConsentClients(db as never, "Marta");
    assert.deepEqual(found.map((c) => [c.name, c.optedIn, c.unsubscribed]).sort(), [["Marta Baja", false, true], ["Marta Pérez", true, false]]);
    assert.equal((await consent.searchConsentClients(db as never, "5550001")).length, 1);
  });
});

describe("migración 0045", () => {
  it("se aplica sobre una base con datos sin tocar lo que ya había", () => {
    const dir = new URL("../d1/migrations/", import.meta.url);
    const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
    const raw = new DatabaseSync(":memory:");
    raw.exec("PRAGMA foreign_keys = ON;");
    raw.exec(readFileSync(new URL("../d1/schema/0001_inicial.sql", import.meta.url), "utf8"));
    for (const f of files.filter((x) => x < "0045")) raw.exec(readFileSync(new URL(f, dir), "utf8"));
    raw.prepare(`INSERT INTO clients (id, name, phone, phone_digits, wa_marketing_opt_in) VALUES ('c1', 'Ana', '+54 9 11 5555-0001', '1155550001', 1)`).run();
    raw.prepare(`INSERT INTO wa_campaigns (id, name, segment, message, status, sent) VALUES ('old', 'Promo vieja', '{"kind":"all"}', 'Hola', 'done', 4)`).run();

    raw.exec(readFileSync(new URL(files.find((f) => f.startsWith("0045"))!, dir), "utf8"));

    assert.deepEqual({ ...(raw.prepare(`SELECT kind, stopped_at AS s, stop_reason AS r, status, sent FROM wa_campaigns WHERE id = 'old'`).get() as object) }, { kind: null, s: null, r: null, status: "done", sent: 4 });
    assert.deepEqual({ ...(raw.prepare(`SELECT wa_marketing_opt_in AS o, wa_opt_in_at AS a, wa_opt_in_by AS b FROM clients WHERE id = 'c1'`).get() as object) }, { o: 1, a: null, b: null });
    assert.throws(() => raw.prepare(`INSERT INTO wa_campaigns (id, name, segment, message, kind) VALUES ('x', 'x', '{}', 'x', 'otra')`).run(), /CHECK/);
    raw.exec(readFileSync(new URL(files.find((f) => f.startsWith("0045"))!, dir), "utf8").replace(/ALTER TABLE[^;]+;/g, ""));
  });
});

describe("borrado del titular", () => {
  it("al dar de baja la cuenta se borran su teléfono de la lista y su reserva, y la exclusión queda por la baja de la ficha", async () => {
    const SECRET = "secreto-de-prueba-de-32-caracteres-o-mas";
    const auth = createAuth({ database: sqlite.raw, secret: SECRET + SECRET, baseURL: "https://opsyndely.la-gambeta.com" });
    const hash = await (await auth.$context).password.hash("clave-segura-123");
    sqlite.raw.prepare(`INSERT INTO "user" (id, name, email, emailVerified, role, createdAt, updatedAt) VALUES ('ua', 'A', 'a@example.test', 1, 'cliente', 'x', 'x')`).run();
    sqlite.raw.prepare(`INSERT INTO "account" (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES ('aa', 'ua', 'credential', 'ua', ?, 'x', 'x')`).run(hash);

    // Invitada desde la ficha de Fudo; después se registró y ahora borra su cuenta.
    const fudo = client(1);
    const created = (await invite.createInviteCampaign(db as never))!;
    await invite.runInviteBatch(db as never, created.id, meta().wa as never);
    const before = (sqlite.raw.prepare(`SELECT COUNT(*) AS n FROM wa_campaign_recipients WHERE client_id = ?`).get(fudo) as { n: number }).n;
    sqlite.raw.prepare(`INSERT INTO clients (id, user_id, name, phone, phone_digits, wa_marketing_opt_in) VALUES ('own', 'ua', 'A', ?, '1155550001', 1)`).run(phone(1));
    // Otra persona invitada: no se toca.
    client(2);
    const second = (await invite.createInviteCampaign(db as never))!;
    await invite.runInviteBatch(db as never, second.id, meta().wa as never);

    // Un renglón de la propia ficha de la cuenta: ese sí se borra.
    sqlite.raw.prepare(`INSERT INTO wa_campaign_recipients (campaign_id, client_id, phone_digits) VALUES (?, 'own', '1155550009')`).run(created.id);

    const result = await deleteOwnAccount(sqlite, auth, { userId: "ua", password: "clave-segura-123" }, { superOwnerEmail: null, hashSecret: SECRET });
    assert.ok(result.ok, result.ok ? "" : result.error);
    const left = (sql: string) => (sqlite.raw.prepare(sql).get() as { n: number }).n;
    assert.equal(left(`SELECT COUNT(*) AS n FROM wa_invites WHERE phone_digits = '1155550001'`), 1, "la reserva se conserva: impide volver a invitar ese número");
    assert.equal(left(`SELECT COUNT(*) AS n FROM wa_campaign_recipients WHERE client_id = 'own'`), 0);
    assert.equal(left(`SELECT COUNT(*) AS n FROM wa_campaign_recipients WHERE client_id = '${fudo}'`), before, "el teléfono del perfil no prueba que esa ficha sea suya");
    assert.equal(left(`SELECT COUNT(*) AS n FROM wa_invites WHERE phone_digits = '1155550002'`), 1, "los de otras personas quedan");

    // La exclusión sobrevive: el teléfono ya no se vuelve a invitar aunque la ficha vieja tenga el permiso.
    sqlite.raw.prepare(`UPDATE clients SET wa_marketing_opt_in = 1 WHERE id = ?`).run(fudo);
    const again = await audience.loadInviteAudience(db as never);
    assert.equal(again.recipients.some((r) => r.key === "1155550001"), false);
    assert.equal(again.excluded.baja >= 1, true);
  });
});

describe("modo demo (base en memoria)", () => {
  it("el flujo completo corre con los datos de ejemplo: audiencia, envío simulado en tandas, una sola vez por teléfono y permiso", async () => {
    const { executePlan } = await import("../src/lib/demo/query.ts");
    const { buildSeed } = await import("../src/lib/demo/seed.ts");
    const store = buildSeed();
    const demo = createFakeClient({
      execute: async (plan) => executePlan(plan as never, store),
      getUser: async () => null, signIn: async () => ({ error: { message: "no" } }), signOut: async () => {},
    });
    const a = await audience.loadInviteAudience(demo as never);
    assert.equal(a.recipients.length, 6);
    assert.deepEqual({ ...a.excluded }, { con_cuenta: 1, baja: 1, sin_permiso: 3, telefono: 1, ya_invitado: 0, duplicado: 0 });

    const created = (await invite.createInviteCampaign(demo as never))!;
    const m = meta();
    const first = await invite.runInviteBatch(demo as never, created.id, m.wa as never);
    assert.equal(first.state, "done");
    assert.equal(m.sent.length, 6);
    assert.equal(await invite.createInviteCampaign(demo as never), null);
    assert.equal((await invite.inviteResults(demo as never, [created.id])).get(created.id)!.sent, 6);

    const found = await consent.searchConsentClients(demo as never, "Hernán");
    assert.equal(found.length, 1);
    assert.deepEqual(await consent.setConsent(demo as never, found[0]!.id, true, "demo-admin"), { ok: true, optedIn: true });
    const luna = (await consent.searchConsentClients(demo as never, "Diego"))[0]!;
    assert.deepEqual(await consent.setConsent(demo as never, luna.id, true, "demo-admin"), { ok: false, reason: "baja" });
  });
});
