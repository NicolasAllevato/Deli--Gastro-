/** Turnstile (success + hostname + action) en login, recuperación y reenvío del mail de confirmación. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTestDb } from "./helpers/sqlite-d1.ts";
import { createAuth } from "../src/lib/data/auth.ts";

const BASE = "https://opsyndely.la-gambeta.com";
const SECRET = crypto.randomUUID() + crypto.randomUUID();

const post = (auth: ReturnType<typeof createAuth>, path: string, body: unknown, extra: Record<string, string> = {}) =>
  auth.handler(
    new Request(`${BASE}/api/auth${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE, "cf-connecting-ip": "9.9.9.9", ...extra },
      body: JSON.stringify(body),
    }),
  );

const siteverify = (result: { success: boolean; hostname?: string; action?: string }) =>
  (async () => new Response(JSON.stringify(result), { status: 200 })) as unknown as typeof fetch;

function build(result?: { success: boolean; hostname?: string; action?: string }) {
  let sent = 0;
  const db = createTestDb();
  const auth = createAuth({
    database: db.raw, loginAttemptsDb: db, secret: SECRET, baseURL: BASE,
    turnstileSecret: "1x0000000000000000000000000000000AA",
    turnstileFetch: result ? siteverify(result) : undefined,
    sendResetPassword: async () => { sent++; },
  });
  return { auth, sent: () => sent };
}

describe("captcha (Turnstile) en recuperación y reenvío", () => {
  it("pedir recuperación sin token responde 400 y no envía", async () => {
    const { auth, sent } = build();
    const r = await post(auth, "/request-password-reset", { email: "a@b.com", redirectTo: "/restablecer" });
    assert.equal(r.status, 400);
    assert.equal(sent(), 0);
  });

  it("con token de otra action o hostname ajeno responde 400", async () => {
    for (const bad of [
      { success: true, hostname: BASE.slice(8), action: "login" },
      { success: true, hostname: "evil.test", action: "recuperar" },
      { success: false },
    ]) {
      const { auth } = build(bad);
      const r = await post(auth, "/request-password-reset", { email: "a@b.com", redirectTo: "/restablecer" }, { "x-captcha-response": "t" });
      assert.equal(r.status, 400);
    }
  });

  it("con token válido (action recuperar) responde 200", async () => {
    const { auth } = build({ success: true, hostname: BASE.slice(8), action: "recuperar" });
    const r = await post(auth, "/request-password-reset", { email: "a@b.com", redirectTo: "/restablecer" }, { "x-captcha-response": "t" });
    assert.equal(r.status, 200);
  });

  it("el reenvío del mail de confirmación exige token (action login)", async () => {
    const sinToken = await post(build().auth, "/send-verification-email", { email: "a@b.com" });
    assert.equal(sinToken.status, 400);
    const conToken = await post(
      build({ success: true, hostname: BASE.slice(8), action: "login" }).auth,
      "/send-verification-email",
      { email: "a@b.com" },
      { "x-captcha-response": "t" },
    );
    assert.notEqual(conToken.status, 400);
  });

  it("el login también exige captcha", async () => {
    const r = await post(build().auth, "/sign-in/email", { email: "a@b.com", password: "xxxxxxxxxxxx" });
    assert.equal(r.status, 401);
    assert.equal(((await r.json()) as { code?: string }).code, "CAPTCHA_REQUIRED");
  });

  it("sin secreto (tests/local) la recuperación sigue respondiendo 200", async () => {
    const auth = createAuth({ database: createTestDb().raw, secret: SECRET, baseURL: BASE });
    const r = await post(auth, "/request-password-reset", { email: "a@b.com", redirectTo: "/restablecer" });
    assert.equal(r.status, 200);
  });
});
