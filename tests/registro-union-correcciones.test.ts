/** Correcciones de la unión por mail: altas que compiten por un número, avisos, reintento, mail con el WhatsApp y cableado de la confirmación. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { actors, createTestDb } from "./helpers/sqlite-d1.ts";
import { createAuth } from "../src/lib/data/auth.ts";
import { registerClient } from "../src/lib/data/client-signup.ts";
import { clientSignupSchema } from "../src/lib/clients/signup-schema.ts";
import { completeSignupLink, linkStatus, markSignupInvalidated, pendingSignupLast4, unlinkByConversation } from "../src/lib/data/client-link.ts";
import { signWaSignupToken } from "../src/lib/clients/wa-signup-token.ts";
import { buildVerifyEmail } from "../src/lib/auth/verify-email.ts";
import { notifySignupLinked } from "../src/lib/whatsapp/signup-linked-notice.ts";
import { maskSignupToken } from "../workers/whatsapp-bot/src/bot/signup-tip.ts";

const { onEmailConfirmedFor } = await import("../src/lib/data/session.ts");

const BASE = "https://opsyndely.la-gambeta.com";
const PHONE = "5491155550142";
const base = { nombre: "Ana", apellido: "Pérez", telefono: "11 5555-0142", calle: "Thames", altura: "856", localidad: "CABA", password: "clave-segura-123", terminos: true as const };
type Db = ReturnType<typeof createTestDb>;
const one = <T>(db: Db, sql: string, ...p: Array<string | number>) => db.raw.prepare(sql).get(...p) as T;
const verify = (auth: { handler: (r: Request) => Promise<Response> }, url: string) => auth.handler(new Request(url, { headers: { origin: BASE } }));

function world() {
  const db = createTestDb();
  db.raw.exec(`INSERT INTO clients (id, name, phone, phone_digits) VALUES ('wa1', 'Ana WA', '+${PHONE}', '1155550142')`);
  db.raw.exec(`INSERT INTO wa_conversations (id, client_phone, client_id) VALUES ('conv1', '${PHONE}', 'wa1')`);
  db.raw.exec(`INSERT INTO points_ledger (id, client_id, delta, description, idempotency_key) VALUES ('pl1', 'wa1', 120, 'compra', 'earn:1')`);
  const sent: string[] = [];
  const auth = createAuth({
    sendResetPassword: async () => {}, database: db.raw, secret: "x".repeat(40), baseURL: BASE, allowSignUp: true, requireEmailVerification: true,
    sendVerificationEmail: async (_to, url) => { sent.push(url); },
    onEmailConfirmed: async (userId) => { await completeSignupLink(db, userId); },
  });
  const register = (email: string) => registerClient(db, auth, clientSignupSchema.parse({ ...base, email }), { waPhone: `+${PHONE}` });
  return { db, auth, sent, register };
}
const accountOf = (db: Db, email: string) => one<{ id: string; phone_verified_at: string | null; total_points: number }>(db, `SELECT c.id, c.phone_verified_at, c.total_points FROM clients c JOIN "user" u ON u.id = c.user_id WHERE u.email = ?`, email);

describe("dos altas con el mismo número", () => {
  it("A confirma, el número se desvincula y B, que confirma después, NO se une", async () => {
    const w = world();
    await w.register("a@example.test");
    await w.register("b@example.test");
    await verify(w.auth, w.sent[0]!);
    assert.ok(accountOf(w.db, "a@example.test").phone_verified_at);
    assert.equal(accountOf(w.db, "b@example.test").phone_verified_at, null);
    assert.equal(one<{ n: number }>(w.db, "SELECT COUNT(*) AS n FROM client_link_codes WHERE code_hash LIKE 'signup:%' AND used_at IS NULL").n, 0, "al unir A, el alta pendiente de B ya no vale");
    assert.equal((await unlinkByConversation(w.db, "conv1")).kind, "unlinked");
    await verify(w.auth, w.sent[1]!);
    assert.equal(accountOf(w.db, "b@example.test").phone_verified_at, null);
    assert.equal(accountOf(w.db, "b@example.test").total_points, 0);
  });

  it("DESVINCULAR rechaza las altas que todavía esperaban el mail de otra ficha", async () => {
    const w = world();
    await w.register("a@example.test");
    await verify(w.auth, w.sent[0]!);
    await w.register("c@example.test");
    assert.equal(one<{ n: number }>(w.db, "SELECT COUNT(*) AS n FROM client_link_codes WHERE code_hash LIKE 'signup:%' AND used_at IS NULL").n, 1);
    await unlinkByConversation(w.db, "conv1");
    assert.equal(one<{ n: number }>(w.db, "SELECT COUNT(*) AS n FROM client_link_codes WHERE code_hash LIKE 'signup:%' AND used_at IS NULL").n, 0);
  });

  it("el mismo link no sirve para una segunda unión", async () => {
    const w = world();
    await w.register("a@example.test");
    await verify(w.auth, w.sent[0]!);
    await unlinkByConversation(w.db, "conv1");
    const again = await completeSignupLink(w.db, one<{ id: string }>(w.db, `SELECT id FROM "user" WHERE email = 'a@example.test'`).id);
    assert.equal(again.kind, "none");
    assert.equal(accountOf(w.db, "a@example.test").phone_verified_at, null);
  });

  it("confirmar dos veces a la vez une una sola vez (los puntos no se duplican)", async () => {
    const w = world();
    await w.register("a@example.test");
    const userId = one<{ id: string }>(w.db, `SELECT id FROM "user"`).id;
    w.db.raw.exec(`UPDATE "user" SET emailVerified = 1`);
    const results = await Promise.all([completeSignupLink(w.db, userId), completeSignupLink(w.db, userId)]);
    assert.equal(results.filter((r) => r.kind === "linked" && !r.replayed).length, 1);
    assert.equal(accountOf(w.db, "a@example.test").total_points, 120);
  });
});

describe("la conversación apunta a la cuenta solo al confirmar", () => {
  it("después del alta y antes del mail la conversación sigue en su ficha", async () => {
    const w = world();
    await w.register("a@example.test");
    assert.equal(one<{ client_id: string }>(w.db, "SELECT client_id FROM wa_conversations WHERE id = 'conv1'").client_id, "wa1");
    await verify(w.auth, w.sent[0]!);
    assert.equal(one<{ client_id: string }>(w.db, "SELECT client_id FROM wa_conversations WHERE id = 'conv1'").client_id, accountOf(w.db, "a@example.test").id);
  });
});

describe("reintento de una unión pendiente", () => {
  it("con el mail confirmado, entrar al perfil (linkStatus) completa la unión que falló; sin confirmar no hace nada", async () => {
    const w = world();
    await w.register("a@example.test");
    const userId = one<{ id: string }>(w.db, `SELECT id FROM "user"`).id;
    const actor = { ...actors.ana, userId };
    assert.equal((await linkStatus(w.db, actor)).linked, false);
    w.db.raw.exec(`UPDATE "user" SET emailVerified = 1`);
    await markSignupInvalidated(w.db, userId);
    const status = await linkStatus(w.db, actor);
    assert.equal(status.linked, true);
    assert.equal(accountOf(w.db, "a@example.test").total_points, 120);
    assert.equal((await linkStatus(w.db, actor)).linked, true, "idempotente");
  });

  it("una unión vencida no se reintenta", async () => {
    const w = world();
    await w.register("a@example.test");
    w.db.raw.exec(`UPDATE "user" SET emailVerified = 1`);
    w.db.raw.exec(`UPDATE client_link_codes SET expires_at = '2000-01-01T00:00:00.000Z'`);
    const status = await linkStatus(w.db, { ...actors.ana, userId: one<{ id: string }>(w.db, `SELECT id FROM "user"`).id });
    assert.equal(status.linked, false);
  });
});

describe("mail de confirmación del alta del bot", () => {
  it("dice a qué WhatsApp se une (últimos 4 dígitos) y que no se confirme si no es suyo", () => {
    const mail = buildVerifyEmail("https://x.test/v", undefined, "0142");
    assert.match(mail.text, /WhatsApp que termina en 0142/);
    assert.match(mail.text, /Si no es tu número, no confirmes/);
    assert.ok(!mail.text.includes("5491155550142"));
  });

  it("un alta sin token no cambia el mail", () => {
    assert.doesNotMatch(buildVerifyEmail("https://x.test/v").text, /WhatsApp/);
  });
});

describe("avisos de la unión", () => {
  it("avisa al WhatsApp unido y al mail de la cuenta, con el teléfono enmascarado", async () => {
    const calls: unknown[] = [];
    await notifySignupLinked({ email: "ana@example.test", phone: `+${PHONE}`, accountName: "Ana" }, {
      sendNotice: async (i) => void calls.push(["wa", i.phone, i.email]),
      sendMail: async (to, masked) => void calls.push(["mail", to, masked]),
    });
    assert.deepEqual(calls, [["wa", `+${PHONE}`, "ana@example.test"], ["mail", "ana@example.test", "•••• 0142"]]);
  });

  it("si un aviso falla, el otro sale igual y nada tira", async () => {
    const calls: string[] = [];
    await notifySignupLinked({ email: "ana@example.test", phone: `+${PHONE}` }, {
      sendNotice: async () => { throw new Error("meta caído"); },
      sendMail: async () => void calls.push("mail"),
    });
    assert.deepEqual(calls, ["mail"]);
  });
});

describe("token del link de un solo uso", () => {
  const SECRET = "s".repeat(40);
  const valid = async (nowMs = Date.now()) => (await signWaSignupToken(SECRET, `+${PHONE}`, nowMs))!;
  const rows = (db: Db) => db.raw.prepare("SELECT code_hash, used_at FROM client_link_codes WHERE code_hash LIKE 'signup:%'").all() as { code_hash: string; used_at: string | null }[];
  const registerWith = (w: ReturnType<typeof world>, email: string, token: string) =>
    registerClient(w.db, w.auth, clientSignupSchema.parse({ ...base, email }), { waPhone: `+${PHONE}`, waToken: token });

  it("en la fila queda el hash del token (no el token) y el prefijo que usan las consultas", async () => {
    const w = world();
    const token = await valid();
    await registerWith(w, "a@example.test", token);
    const [row] = rows(w.db);
    assert.match(row!.code_hash, /^signup:[0-9a-f]{64}:[0-9a-f-]{36}$/);
    assert.ok(!row!.code_hash.includes(token));
  });

  it("después de unir con el link, el mismo link no encola otra unión", async () => {
    const w = world();
    const token = await valid();
    await registerWith(w, "a@example.test", token);
    await verify(w.auth, w.sent[0]!);
    await unlinkByConversation(w.db, "conv1");
    await registerWith(w, "b@example.test", token);
    assert.equal(rows(w.db).filter((r) => r.used_at === null).length, 0);
  });

  it("repetir el alta con el mismo link sigue valiendo si la unión nunca se resolvió (mail mal escrito)", async () => {
    const w = world();
    const token = await valid();
    await registerWith(w, "mal@example.test", token);
    w.db.raw.exec(`UPDATE "user" SET createdAt = '2000-01-01T00:00:00.000Z'`);
    await registerWith(w, "bien@example.test", token);
    // La cuenta del mail mal escrito sigue sin confirmar; la nueva también queda pendiente con el mismo link.
    assert.equal(rows(w.db).filter((r) => r.used_at === null).length, 2);
    await verify(w.auth, w.sent[1]!);
    assert.ok(accountOf(w.db, "bien@example.test").phone_verified_at);
    assert.equal(rows(w.db).filter((r) => r.used_at === null).length, 0, "al unir la buena, la del mail mal escrito deja de valer");
  });

  it("un link emitido antes de la última desvinculación del número no sirve; uno emitido después sí", async () => {
    const w = world();
    const old = await valid(Date.now() - 3 * 3600_000);
    await registerClient(w.db, w.auth, clientSignupSchema.parse({ ...base, email: "a@example.test" }), { waPhone: `+${PHONE}` });
    await verify(w.auth, w.sent[0]!);
    await unlinkByConversation(w.db, "conv1");
    await registerWith(w, "b@example.test", old);
    assert.equal(rows(w.db).filter((r) => r.used_at === null).length, 0, "el link viejo no encola");
    await registerWith(w, "c@example.test", await valid(Date.now() + 1000));
    assert.equal(rows(w.db).filter((r) => r.used_at === null).length, 1, "el link nuevo sí");
  });
});

describe("mail de confirmación: los 4 dígitos salen del envío mismo", () => {
  it("con una unión pendiente salen en el alta y en cualquier reenvío; sin ella no", async () => {
    const w = world();
    assert.equal(await pendingSignupLast4(w.db, "a@example.test"), null);
    await w.register("a@example.test");
    assert.equal(await pendingSignupLast4(w.db, "a@example.test"), "0142");
    assert.equal(await pendingSignupLast4(w.db, "otro@example.test"), null);
    w.db.raw.exec(`UPDATE client_link_codes SET used_at = '2026-01-01T00:00:00.000Z', outcome = 'rejected'`);
    assert.equal(await pendingSignupLast4(w.db, "a@example.test"), null);
  });
});

describe("reintento de la unión: misma función de avisos y solo con la invalidación registrada", () => {
  it("sin la marca de la contraseña invalidada, linkStatus no une aunque el mail esté confirmado", async () => {
    const w = world();
    await w.register("a@example.test");
    w.db.raw.exec(`UPDATE "user" SET emailVerified = 1`);
    const userId = one<{ id: string }>(w.db, `SELECT id FROM "user"`).id;
    assert.equal((await linkStatus(w.db, { ...actors.ana, userId })).linked, false);
    await markSignupInvalidated(w.db, userId);
    const calls: string[] = [];
    const status = await linkStatus(w.db, { ...actors.ana, userId }, { onLinked: async (r) => void calls.push(r.phone) });
    assert.equal(status.linked, true);
    assert.deepEqual(calls, [`${PHONE}`]);
  });
});

describe("cableado de la confirmación del mail", () => {
  it("la devolución de llamada de session.ts une la cuenta y los avisos que fallen no la rompen", async () => {
    const w = world();
    await w.register("ana@example.test");
    const userId = one<{ id: string }>(w.db, `SELECT id FROM "user"`).id;
    w.db.raw.exec(`UPDATE "user" SET emailVerified = 1`);
    await onEmailConfirmedFor(w.db)(userId);
    assert.equal(one<{ n: number }>(w.db, "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'cliente.alta_clave_invalidada'").n, 1);
    assert.equal(accountOf(w.db, "ana@example.test").total_points, 120);
    await onEmailConfirmedFor(w.db)(userId);
    assert.equal(accountOf(w.db, "ana@example.test").total_points, 120, "repetirla no une dos veces");
  });
});

describe("token del link en el historial", () => {
  it("se tapa el token y se conserva el comienzo del texto", () => {
    const text = "Sumá puntos con tus pedidos 🍕 Creá tu cuenta con este link: https://pedidos.test/registro?wa=abc123.def456-_\nEl link es solo para vos.";
    const masked = maskSignupToken(text);
    assert.equal(masked, "Sumá puntos con tus pedidos 🍕 Creá tu cuenta con este link: https://pedidos.test/registro?wa=…\nEl link es solo para vos.");
    assert.ok(masked.startsWith("Sumá puntos con tus pedidos"));
  });
});
