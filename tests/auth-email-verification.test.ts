/** Confirmación de cuenta: bloquea el ingreso hasta confirmar, no toca a los ya verificados. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTestDb } from "./helpers/sqlite-d1.ts";
import { createAuth } from "../src/lib/data/auth.ts";

const BASE = "https://opsyndely.la-gambeta.com";
const SECRET = crypto.randomUUID() + crypto.randomUUID();
const PASSWORD = "clave-segura-123";

const post = (auth: ReturnType<typeof createAuth>, path: string, body: unknown) =>
  auth.handler(
    new Request(`${BASE}/api/auth${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE, "cf-connecting-ip": "2.2.2.2" },
      body: JSON.stringify(body),
    }),
  );

function setup() {
  const db = createTestDb();
  const sent: Array<{ to: string; url: string }> = [];
  const auth = createAuth({
    database: db.raw,
    secret: SECRET,
    baseURL: BASE,
    allowSignUp: true,
    requireEmailVerification: true,
    sendVerificationEmail: async (to, url) => {
      sent.push({ to, url });
    },
  });
  return { db, auth, sent };
}

describe("confirmación de email", () => {
  it("el alta no manda mail sola; el envío explícito sí, y el ingreso queda bloqueado hasta confirmar", async () => {
    const { db, auth, sent } = setup();
    const signUp = await post(auth, "/sign-up/email", { email: "n@x.test", password: PASSWORD, name: "N" });
    assert.equal(signUp.status, 200);
    assert.equal(sent.length, 0);
    await post(auth, "/send-verification-email", { email: "n@x.test", callbackURL: "/login" });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, "n@x.test");
    assert.ok(sent[0].url.includes("/verify-email?token="));

    const blocked = await post(auth, "/sign-in/email", { email: "n@x.test", password: PASSWORD });
    assert.equal(blocked.status, 403);
    assert.ok(!blocked.headers.get("set-cookie"), "sin sesión");

    db.raw.prepare(`UPDATE "user" SET emailVerified = 1 WHERE email = 'n@x.test'`).run();
    const ok = await post(auth, "/sign-in/email", { email: "n@x.test", password: PASSWORD });
    assert.equal(ok.status, 200);
  });

  it("reenviar manda otro mail", async () => {
    const { auth, sent } = setup();
    await post(auth, "/sign-up/email", { email: "r@x.test", password: PASSWORD, name: "R" });
    const res = await post(auth, "/send-verification-email", { email: "r@x.test", callbackURL: "/login" });
    assert.equal(res.status, 200);
    assert.equal(sent.length, 1);
  });

  it("sin la opción activa (tests, otros usos) no bloquea", async () => {
    const db = createTestDb();
    const auth = createAuth({ database: db.raw, secret: SECRET, baseURL: BASE, allowSignUp: true });
    await post(auth, "/sign-up/email", { email: "z@x.test", password: PASSWORD, name: "Z" });
    const res = await post(auth, "/sign-in/email", { email: "z@x.test", password: PASSWORD });
    assert.equal(res.status, 200);
  });
});
