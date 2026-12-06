/** Login con mail: 3 intentos, bloqueo de 30 min y UN mail de recuperación (mock, nunca se envía nada real). */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTestDb } from "./helpers/sqlite-d1.ts";
import { createAuth } from "../src/lib/data/auth.ts";
import { LOGIN_BLOCKED_MESSAGE, claimResetMail, loginKey } from "../src/lib/data/login-attempts.ts";

const BASE = "https://opsyndely.la-gambeta.com";
const SECRET = crypto.randomUUID() + crypto.randomUUID();
const PASS = "contraseña-correcta-1";

async function setup() {
  const db = createTestDb();
  const sent: string[] = [];
  const auth = createAuth({
    database: db.raw,
    secret: SECRET,
    baseURL: BASE,
    allowSignUp: true,
    loginAttemptsDb: db,
    sendResetPassword: async (to) => {
      sent.push(to);
    },
  });
  await auth.api.signUpEmail({ body: { email: "Ana@x.test", password: PASS, name: "Ana" } });
  db.raw.prepare(`UPDATE "user" SET emailVerified = 1`).run();
  let ip = 0;
  const login = async (email: string, password: string) => {
    const res = await auth.handler(
      new Request(`${BASE}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE, "cf-connecting-ip": `10.0.0.${++ip}` },
        body: JSON.stringify({ email, password }),
      }),
    );
    return { status: res.status, body: (await res.json().catch(() => ({}))) as { message?: string } };
  };
  return { db, sent, login };
}

describe("límite de 3 intentos en el login con mail", () => {
  it("el 3.º fallo bloquea, manda UN mail y responde el mensaje fijo", async () => {
    const { sent, login } = await setup();
    assert.equal((await login("ana@x.test", "mala-1234567")).status, 401);
    assert.equal((await login("ana@x.test", "mala-1234567")).status, 401);
    const third = await login("ana@x.test", "mala-1234567");
    // El 3.º conserva el 401 del intento fallido (Better Auth no cambia el status en el after); lo que importa es el mensaje.
    assert.equal(third.status, 401);
    assert.equal(third.body.message, LOGIN_BLOCKED_MESSAGE);
    assert.deepEqual(sent, ["Ana@x.test".toLowerCase()]);
    // Bloqueada: ni la contraseña correcta entra y no se reenvía el mail.
    const ok = await login("ana@x.test", PASS);
    assert.equal(ok.status, 429);
    await login("ANA@x.test", "otra-mala-1234");
    assert.equal(sent.length, 1);
  });

  it("login correcto antes del límite borra el contador", async () => {
    const { db, login } = await setup();
    await login("ana@x.test", "mala-1234567");
    await login("ana@x.test", "mala-1234567");
    assert.equal((await login("ana@x.test", PASS)).status, 200);
    const row = await db.prepare("SELECT 1 AS x FROM courier_pin_attempts WHERE key = ?").bind(loginKey("ana@x.test")).first();
    assert.equal(row, null);
    // Vuelve a tener 3 intentos.
    assert.equal((await login("ana@x.test", "mala-1234567")).status, 401);
  });

  it("la 3.ª vez con la contraseña correcta entra (el bloqueo es por fallos)", async () => {
    const { login } = await setup();
    await login("ana@x.test", "mala-1234567");
    await login("ana@x.test", "mala-1234567");
    assert.equal((await login("ana@x.test", PASS)).status, 200);
  });

  it("mail inexistente: mismo mensaje y no se envía nada", async () => {
    const { sent, login } = await setup();
    await login("nadie@x.test", "mala-1234567");
    await login("nadie@x.test", "mala-1234567");
    const third = await login("nadie@x.test", "mala-1234567");
    // El 3.º conserva el 401 del intento fallido (Better Auth no cambia el status en el after); lo que importa es el mensaje.
    assert.equal(third.status, 401);
    assert.equal(third.body.message, LOGIN_BLOCKED_MESSAGE);
    assert.deepEqual(sent, []);
  });

  it("claimResetMail: solo uno cada 30 min por cuenta", async () => {
    const { db } = await setup();
    const t = new Date("2026-12-05T10:00:00Z");
    assert.equal(await claimResetMail(db, "a@x.test", t), true);
    assert.equal(await claimResetMail(db, "A@x.test", new Date(t.getTime() + 29 * 60_000)), false);
    assert.equal(await claimResetMail(db, "a@x.test", new Date(t.getTime() + 31 * 60_000)), true);
  });
});
