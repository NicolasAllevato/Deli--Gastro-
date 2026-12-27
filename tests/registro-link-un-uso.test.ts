/** El link de alta del bot sirve una vez y muere ante cualquier vinculación, desvinculación o reversión posterior a su emisión. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { actors, createTestDb } from "./helpers/sqlite-d1.ts";
import { createAuth } from "../src/lib/data/auth.ts";
import { registerClient } from "../src/lib/data/client-signup.ts";
import { clientSignupSchema } from "../src/lib/clients/signup-schema.ts";
import { completeSignupLink, unlinkAccount, unlinkByConversation } from "../src/lib/data/client-link.ts";
import { revertLink } from "../src/lib/data/client-link-revert.ts";
import { updateClient } from "../src/lib/data/clients.ts";
import { signWaSignupToken, verifyWaSignupToken } from "../src/lib/clients/wa-signup-token.ts";

const BASE = "https://opsyndely.la-gambeta.com";
const PHONE = "5491155550142";
const SECRET = "s".repeat(40);
const HOUR = 3_600_000;
const base = { nombre: "Ana", apellido: "Pérez", telefono: "11 5555-0142", calle: "Thames", altura: "856", localidad: "CABA", password: "clave-segura-123", terminos: true as const };
type Db = ReturnType<typeof createTestDb>;
const one = <T>(db: Db, sql: string, ...p: Array<string | number>) => db.raw.prepare(sql).get(...p) as T;

function world() {
  const db = createTestDb();
  db.raw.exec(`INSERT INTO clients (id, name, phone, phone_digits) VALUES ('wa1', 'Ana WA', '+${PHONE}', '1155550142')`);
  db.raw.exec(`INSERT INTO wa_conversations (id, client_phone, client_id) VALUES ('conv1', '${PHONE}', 'wa1')`);
  db.raw.exec(`INSERT INTO points_ledger (id, client_id, delta, description, idempotency_key) VALUES ('pl1', 'wa1', 120, 'compra', 'earn:1')`);
  const sent = new Map<string, string>();
  const auth = createAuth({
    sendResetPassword: async () => {}, database: db.raw, secret: "x".repeat(40), baseURL: BASE, allowSignUp: true, requireEmailVerification: true,
    sendVerificationEmail: async (to, url) => { sent.set(to, url); },
    onEmailConfirmed: async (userId) => { await completeSignupLink(db, userId); },
  });
  /** Como la ruta de registro: solo un token que verifica aporta el teléfono. */
  const register = async (email: string, token: string) => {
    const waPhone = await verifyWaSignupToken(SECRET, token);
    await registerClient(db, auth, clientSignupSchema.parse({ ...base, email }), waPhone ? { waPhone, waToken: token } : {});
  };
  const confirm = (email: string) => auth.handler(new Request(sent.get(email)!, { headers: { origin: BASE } }));
  return { db, register, confirm };
}
type World = ReturnType<typeof world>;

const accountOf = (db: Db, email: string) =>
  one<{ id: string; user_id: string; phone_verified_at: string | null; total_points: number }>(db, `SELECT c.id, c.user_id, c.phone_verified_at, c.total_points FROM clients c JOIN "user" u ON u.id = c.user_id WHERE u.email = ?`, email);
const tokenAt = async (agoMs: number) => (await signWaSignupToken(SECRET, `+${PHONE}`, Date.now() - agoMs))!;
const actorOf = (userId: string) => ({ ...actors.ana, userId });
const admin = actors.admin;

/** Cambia el último carácter de la firma por otro que decodifica a los mismos bytes (bits sin usar del base64url). */
function alias(token: string): string {
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  return token.slice(0, -1) + abc[abc.indexOf(token.slice(-1)) ^ 1];
}

async function linkAccount(w: World, token: string) {
  await w.register("a@example.test", token);
  await w.confirm("a@example.test");
  assert.ok(accountOf(w.db, "a@example.test").phone_verified_at);
  return accountOf(w.db, "a@example.test");
}

const editPhone = async (w: World, phone: string) => {
  const acc = accountOf(w.db, "a@example.test");
  await updateClient(w.db, actorOf(acc.user_id), acc.id, { phone });
};

const releases: Array<[string, (w: World) => Promise<unknown>]> = [
  ["DESVINCULAR", (w) => unlinkByConversation(w.db, "conv1")],
  ["desvincular desde el portal", (w) => unlinkAccount(w.db, actorOf(accountOf(w.db, "a@example.test").user_id))],
  ["reversión del admin", async (w) => {
    const audit = one<{ id: string }>(w.db, "SELECT id FROM audit_log WHERE action = 'cliente.vinculo_whatsapp'");
    assert.equal((await revertLink(w.db, admin, audit.id)).kind, "reverted");
  }],
  ["cambio de teléfono en el perfil", (w) => editPhone(w, "11 5555-9999")],
];

async function assertNotLinked(w: World, email: string) {
  await w.confirm(email);
  const acc = accountOf(w.db, email);
  assert.equal(acc.phone_verified_at, null, email);
  assert.equal(acc.total_points, 0, email);
}

describe("el link de alta no revive después de soltar el número", () => {
  for (const [name, release] of releases) {
    it(`${name}: el mismo token, el alterado y otro anterior no unen ni mueven puntos`, async () => {
      const w = world();
      const used = await tokenAt(2 * HOUR);
      const other = await tokenAt(3 * HOUR);
      await linkAccount(w, used);
      await release(w);
      await editPhone(w, "11 5555-7777");
      const attempts = [["b@example.test", used], ["c@example.test", alias(used)], ["d@example.test", other]] as const;
      for (const [email, token] of attempts) {
        await w.register(email, token);
        await assertNotLinked(w, email);
      }
    });

    it(`${name}: un token emitido entre la vinculación y la desvinculación no sirve aunque se edite el teléfono`, async () => {
      const w = world();
      await linkAccount(w, await tokenAt(12 * HOUR));
      w.db.raw.exec(`UPDATE audit_log SET created_at = '${new Date(Date.now() - 10 * HOUR).toISOString()}' WHERE action = 'cliente.vinculo_whatsapp'`);
      const between = await tokenAt(HOUR);
      await release(w);
      await editPhone(w, "11 5555-7777");
      await w.register("b@example.test", between);
      await assertNotLinked(w, "b@example.test");
    });

    it(`${name}: un alta que ya esperaba el mail deja de valer`, async () => {
      const w = world();
      await linkAccount(w, await tokenAt(12 * HOUR));
      w.db.raw.exec(`UPDATE audit_log SET created_at = '${new Date(Date.now() - 10 * HOUR).toISOString()}' WHERE action = 'cliente.vinculo_whatsapp'`);
      await w.register("b@example.test", await tokenAt(HOUR));
      await release(w);
      await assertNotLinked(w, "b@example.test");
    });
  }

  describe("desvincular una cuenta que no probó el número", () => {
    /** Cuenta sin verificar que puso en su perfil el teléfono de otra persona. */
    async function stranger(w: World) {
      await w.register("x@example.test", "sin-token");
      await w.confirm("x@example.test");
      const acc = accountOf(w.db, "x@example.test");
      assert.equal(acc.phone_verified_at, null);
      return acc;
    }

    it("el alta pendiente del dueño sigue viva y su link une al confirmar", async () => {
      const w = world();
      await w.register("b@example.test", await tokenAt(HOUR));
      await unlinkAccount(w.db, actorOf((await stranger(w)).user_id));
      await w.confirm("b@example.test");
      assert.ok(accountOf(w.db, "b@example.test").phone_verified_at);
    });

    it("un link ya emitido del dueño sigue sirviendo", async () => {
      const w = world();
      const token = await tokenAt(HOUR);
      await unlinkAccount(w.db, actorOf((await stranger(w)).user_id));
      await w.register("b@example.test", token);
      await w.confirm("b@example.test");
      assert.ok(accountOf(w.db, "b@example.test").phone_verified_at);
    });
  });

  it("poner un teléfono ajeno en el perfil después de desvincular o cambiar el propio no quema los links de ese número", async () => {
    for (const release of ["desvincular", "cambiar teléfono"]) {
      const w = world();
      w.db.raw.exec(`INSERT INTO wa_conversations (id, client_phone) VALUES ('conv2', '5491155550199')`);
      const victim = (await signWaSignupToken(SECRET, "+5491155550199", Date.now() - HOUR))!;
      const acc = await linkAccount(w, await tokenAt(2 * HOUR));
      if (release === "desvincular") await unlinkByConversation(w.db, "conv1");
      await editPhone(w, "11 5555-0199");
      await unlinkAccount(w.db, actorOf(acc.user_id));
      await w.register("b@example.test", victim);
      await w.confirm("b@example.test");
      assert.ok(accountOf(w.db, "b@example.test").phone_verified_at, release);
    }
  });

  it("un token emitido después de desvincular sí une", async () => {
    const w = world();
    await linkAccount(w, await tokenAt(2 * HOUR));
    await unlinkByConversation(w.db, "conv1");
    await w.register("b@example.test", (await signWaSignupToken(SECRET, `+${PHONE}`, Date.now() + 1000))!);
    await w.confirm("b@example.test");
    assert.ok(accountOf(w.db, "b@example.test").phone_verified_at);
  });

  it("el detalle de la auditoría no guarda el teléfono", async () => {
    const w = world();
    await linkAccount(w, await tokenAt(HOUR));
    await editPhone(w, "11 5555-9999");
    const rows = w.db.raw.prepare("SELECT detail FROM audit_log").all() as { detail: string }[];
    assert.ok(rows.some((r) => r.detail.includes('"conversaciones":["conv1"]')));
    for (const r of rows) assert.ok(!/55550142|55559999/.test(r.detail), r.detail);
  });

  it("una fila vieja de auditoría, sin conversación, sigue valiendo por el teléfono de la ficha", async () => {
    const w = world();
    w.db.raw.exec(`INSERT INTO audit_log (id, action, detail) VALUES ('vieja', 'cliente.desvinculo_whatsapp', '{"cuenta":"wa1","via":"portal"}')`);
    await w.register("b@example.test", await tokenAt(HOUR));
    await assertNotLinked(w, "b@example.test");
  });

  it("repetir el alta con el mail mal escrito (sin confirmar) sigue permitido", async () => {
    const w = world();
    const token = await tokenAt(HOUR);
    await w.register("mal@example.test", token);
    w.db.raw.exec(`UPDATE "user" SET createdAt = '2000-01-01T00:00:00.000Z'`);
    await w.register("bien@example.test", token);
    await w.confirm("bien@example.test");
    assert.ok(accountOf(w.db, "bien@example.test").phone_verified_at);
  });

  it("dos altas simultáneas con el mismo link y con la variante alterada: gana una", async () => {
    const w = world();
    const token = await tokenAt(HOUR);
    await Promise.all([w.register("a@example.test", token), w.register("b@example.test", token), w.register("c@example.test", alias(token))]);
    await Promise.all(["a@example.test", "b@example.test", "c@example.test"].map((e) => w.confirm(e)));
    const accounts = ["a@example.test", "b@example.test", "c@example.test"].map((e) => accountOf(w.db, e));
    assert.equal(accounts.filter((a) => a.phone_verified_at).length, 1);
    assert.equal(accounts.reduce((n, a) => n + a.total_points, 0), 120);
    assert.equal(accounts[2]!.phone_verified_at, null);
  });
});
