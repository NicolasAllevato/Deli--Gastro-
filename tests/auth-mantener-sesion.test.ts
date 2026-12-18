import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTestDb } from "./helpers/sqlite-d1.ts";
import { createAuth, SESSION_TTL_S } from "../src/lib/data/auth.ts";
import { sessionUserWith } from "../src/lib/data/session.ts";

const BASE = "https://opsyndely.la-gambeta.com";
const DAY_MS = 24 * 60 * 60 * 1000;

async function login(rememberMe?: boolean) {
  const db = createTestDb();
  const auth = createAuth({ database: db.raw, secret: crypto.randomUUID() + crypto.randomUUID(), baseURL: BASE, allowSignUp: true });
  const post = (path: string, body: unknown) =>
    auth.handler(new Request(`${BASE}/api/auth${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE, "cf-connecting-ip": "1.1.1.1" },
      body: JSON.stringify(body),
    }));
  const cred = { email: "a@x.test", password: "clave-segura-123" };
  await post("/sign-up/email", { ...cred, name: "A" });
  const res = await post("/sign-in/email", { ...cred, ...(rememberMe === undefined ? {} : { rememberMe }) });
  assert.equal(res.status, 200);
  const setCookies = res.headers.getSetCookie();
  const headers = new Headers({ cookie: setCookies.map((c) => c.split(";")[0]).join("; "), "cf-connecting-ip": "1.1.1.1" });
  return { db, auth, headers, tokenCookie: setCookies.find((c) => c.includes("session_token=")) ?? "" };
}

const maxAge = new RegExp(`Max-Age=${SESSION_TTL_S}`, "i");

describe("mantener la sesión iniciada", () => {
  it("con la casilla marcada la cookie dura; sin marcar se borra al cerrar el navegador", async () => {
    assert.match((await login(true)).tokenCookie, maxAge);
    const sinRecordar = (await login(false)).tokenCookie;
    assert.ok(sinRecordar);
    assert.doesNotMatch(sinRecordar, /Max-Age|Expires/i);
  });

  it("navegar por el panel no consume la renovación: la cookie se renueva igual", async () => {
    const { db, auth, headers } = await login(true);
    const enDosDias = new Date(Date.now() + SESSION_TTL_S * 1000 - 2 * DAY_MS).toISOString();
    db.raw.prepare(`UPDATE "session" SET expiresAt = ?`).run(enDosDias);

    assert.equal((await sessionUserWith(auth, headers))?.email, "a@x.test");
    const res = await auth.handler(new Request(`${BASE}/api/auth/get-session`, { headers }));
    assert.match(res.headers.getSetCookie().find((c) => c.includes("session_token=")) ?? "", maxAge);
  });
});
