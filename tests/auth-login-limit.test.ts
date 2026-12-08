/** Login con mail: 3 intentos, bloqueo de 30 min y UN mail de recuperación (mock, nunca se envía nada real). */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTestDb } from "./helpers/sqlite-d1.ts";
import { createAuth } from "../src/lib/data/auth.ts";
import { LOGIN_BLOCKED_MESSAGE, claimResetMail, claimResetMailQuota, loginKey } from "../src/lib/data/login-attempts.ts";

const BASE = "https://opsyndely.la-gambeta.com";
const SECRET = crypto.randomUUID() + crypto.randomUUID();
const PASS = "contraseña-correcta-1";

type SiteVerify = { success: boolean; hostname?: string; action?: string };

async function setup(opts: { verified?: boolean; captcha?: SiteVerify } = {}) {
  const verifyCalls: string[] = [];
  const db = createTestDb();
  const sent: { to: string; url: string }[] = [];
  const auth = createAuth({
    database: db.raw,
    secret: SECRET,
    baseURL: BASE,
    allowSignUp: true,
    loginAttemptsDb: db,
    requireEmailVerification: opts.verified === false,
    ...(opts.captcha
      ? {
          turnstileSecret: "secreto-de-prueba",
          turnstileSiteKey: "site-key-de-prueba",
          turnstileFetch: (async (_url: unknown, init?: { body?: URLSearchParams }) => {
            verifyCalls.push(String(init?.body?.get("response")));
            return new Response(JSON.stringify(opts.captcha), { status: 200 });
          }) as unknown as typeof fetch,
        }
      : {}),
    sendResetPassword: async (to, url) => {
      sent.push({ to, url });
    },
  });
  await auth.api.signUpEmail({ body: { email: "Ana@x.test", password: PASS, name: "Ana" } });
  if (opts.verified !== false) db.raw.prepare(`UPDATE "user" SET emailVerified = 1`).run();
  const call = async (path: string, body: unknown, ip: string, extra: Record<string, string> = {}) => {
    const res = await auth.handler(
      new Request(`${BASE}/api/auth${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE, ...(ip ? { "cf-connecting-ip": ip } : {}), ...extra },
        body: JSON.stringify(body),
      }),
    );
    return { status: res.status, body: (await res.json().catch(() => ({}))) as { message?: string; code?: string } };
  };
  const login = (email: string, password: string, ip = "10.0.0.1", token?: string) =>
    call("/sign-in/email", { email, password }, ip, token ? { "x-captcha-response": token } : {});
  return { db, sent, login, call, verifyCalls };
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
    assert.deepEqual(sent.map((m) => m.to), ["ana@x.test"]);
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
    const row = await db.prepare("SELECT 1 AS x FROM courier_pin_attempts WHERE key = ?").bind(loginKey("ana@x.test", "10.0.0.1")).first();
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

describe("límite de login: IP, contador por mail, limpieza y reseteo", () => {
  it("bloquear desde una IP no bloquea a la dueña desde otra IP", async () => {
    const { login } = await setup();
    for (let i = 0; i < 3; i++) await login("ana@x.test", "mala-1234567", "6.6.6.6");
    assert.equal((await login("ana@x.test", "mala-1234567", "6.6.6.6")).status, 429);
    assert.equal((await login("ana@x.test", PASS, "7.7.7.7")).status, 200);
  });

  it("10 fallos de varias IP bloquean el mail entero y mandan el mail de recuperación", async () => {
    const { sent, login } = await setup();
    for (let i = 0; i < 9; i++) {
      assert.equal((await login("ana@x.test", "mala-1234567", `5.5.${Math.floor(i / 2)}.1`)).status, 401);
    }
    assert.equal(sent.length, 0);
    const tenth = await login("ana@x.test", "mala-1234567", "5.5.9.1");
    assert.equal(tenth.body.message, LOGIN_BLOCKED_MESSAGE);
    assert.equal(sent.length, 1);
    // La contraseña correcta del dueño nunca queda bloqueada por el tope por mail solo.
    assert.equal((await login("ana@x.test", PASS, "8.8.8.8")).status, 200);
    // Un fallo más desde otra IP sigue respondiendo el bloqueo, sin reenviar el mail (tope 1/30 min).
    assert.equal((await login("ana@x.test", "mala-1234567", "4.4.4.4")).body.message, LOGIN_BLOCKED_MESSAGE);
    assert.equal(sent.length, 1);
  });

  it("el intento correcto descuenta el del tope por mail y levanta el bloqueo que provocó", async () => {
    const { db, login } = await setup();
    for (let i = 0; i < 9; i++) await login("ana@x.test", "mala-1234567", `3.3.${Math.floor(i / 2)}.1`);
    assert.equal((await login("ana@x.test", PASS, "3.3.9.1")).status, 200);
    const row = await db
      .prepare("SELECT failures, locked_until FROM courier_pin_attempts WHERE key = 'login-mail-any:ana@x.test'")
      .first<{ failures: number; locked_until: string | null }>();
    assert.equal(row?.failures, 9);
    assert.equal(row?.locked_until, null);
  });

  it("sin IP confiable usa la clave por mail (login-mail-noip) con máx. 3", async () => {
    const { db, login } = await setup();
    assert.equal((await login("ana@x.test", "mala-1234567", "")).status, 401);
    assert.equal((await login("ana@x.test", "mala-1234567", "")).status, 401);
    assert.equal((await login("ana@x.test", "mala-1234567", "")).body.message, LOGIN_BLOCKED_MESSAGE);
    assert.equal((await login("ana@x.test", PASS, "")).status, 429);
    const keys = db.raw.prepare("SELECT key FROM courier_pin_attempts WHERE key LIKE 'login-mail%:%'").all() as { key: string }[];
    assert.ok(keys.some((k) => k.key === "login-mail-noip:ana@x.test"));
    assert.ok(!keys.some((k) => k.key.startsWith("login-mail:")));
  });

  it("topes de mails de recuperación: 3 por IP por hora y 50 globales por hora", async () => {
    const { db } = await setup();
    const t = new Date("2026-12-05T10:00:00Z");
    for (const m of ["a", "b", "c"]) assert.equal(await claimResetMailQuota(db, `${m}@x.test`, "1.1.1.1", t), true);
    assert.equal(await claimResetMailQuota(db, "d@x.test", "1.1.1.1", t), false);
    assert.equal(await claimResetMailQuota(db, "d@x.test", "2.2.2.2", new Date(t.getTime() + 61 * 60_000)), true);
    // Global: ya van 4 reservas globales (3 + 1 + 1 = 5 con la anterior); se llega al tope de 50.
    let granted = 0;
    for (let i = 0; i < 60; i++) {
      if (await claimResetMailQuota(db, `g${i}@x.test`, `9.9.${i}.1`, new Date(t.getTime() + 62 * 60_000))) granted++;
    }
    assert.ok(granted <= 50 && granted >= 45);
    assert.equal(await claimResetMailQuota(db, "z@x.test", "8.8.8.8", new Date(t.getTime() + 62 * 60_000)), false);
  });

  it("un pedido que no es login real (400) no limpia el contador", async () => {
    const { call, login } = await setup();
    await login("ana@x.test", "mala-1234567");
    await login("ana@x.test", "mala-1234567");
    await call("/sign-in/email", { email: "ana@x.test" }, "10.0.0.1"); // sin password: 400
    // Si hubiera limpiado, esta sería el 1.er fallo (401); el contador sigue en pie y se bloquea.
    const next = await login("ana@x.test", "mala-1234567");
    assert.notEqual(next.status, 200);
    assert.equal(next.body.message, LOGIN_BLOCKED_MESSAGE);
  });

  it("403 EMAIL_NOT_VERIFIED (contraseña correcta) sí limpia el contador", async () => {
    const { login } = await setup({ verified: false });
    await login("ana@x.test", "mala-1234567");
    await login("ana@x.test", "mala-1234567");
    assert.equal((await login("ana@x.test", PASS)).status, 403);
    assert.equal((await login("ana@x.test", "mala-1234567")).status, 401);
    assert.equal((await login("ana@x.test", "mala-1234567")).status, 401);
  });

  it("restablecer la contraseña con éxito levanta el bloqueo", async () => {
    const { sent, login, call } = await setup();
    for (let i = 0; i < 3; i++) await login("ana@x.test", "mala-1234567");
    assert.equal((await login("ana@x.test", PASS)).status, 429);
    const token = new URL(sent[0].url).pathname.split("/").pop();
    const reset = await call("/reset-password", { token, newPassword: "nueva-contraseña-123" }, "10.0.0.1");
    assert.equal(reset.status, 200);
    assert.equal((await login("ana@x.test", "nueva-contraseña-123")).status, 200);
  });
});

describe("Turnstile en todo login", () => {
  const GOOD: SiteVerify = { success: true, hostname: "opsyndely.la-gambeta.com", action: "login" };

  it("sin token pide captcha desde el primer intento y no cuenta el intento", async () => {
    const { login, verifyCalls, db } = await setup({ captcha: GOOD });
    const noToken = await login("ana@x.test", PASS);
    assert.equal(noToken.status, 401);
    assert.equal(noToken.body.code, "CAPTCHA_REQUIRED");
    assert.equal(db.raw.prepare("SELECT 1 FROM courier_pin_attempts").get(), undefined);
    assert.deepEqual(verifyCalls, []);
  });

  for (const email of ["ana@x.test", "nadie@x.test"]) {
    it(`con token válido se verifica en cada intento (${email})`, async () => {
      const { login, verifyCalls } = await setup({ captcha: GOOD });
      const wrong = await login(email, "mala-1234567", "1.1.1.1", "token-1");
      assert.notEqual(wrong.body.code, "CAPTCHA_REQUIRED");
      const withToken = await login(email, PASS, "1.1.1.1", "token-2");
      assert.deepEqual(verifyCalls, ["token-1", "token-2"]);
      // Cuenta real: entra; inexistente: 401 normal (contraseña inválida), sin CAPTCHA_REQUIRED.
      if (email === "ana@x.test") assert.equal(withToken.status, 200);
      else assert.notEqual(withToken.body.code, "CAPTCHA_REQUIRED");
    });
  }

  it("token inválido, hostname o action incorrectos: CAPTCHA_REQUIRED sin verificar la contraseña", async () => {
    for (const bad of [{ success: false }, { ...GOOD, hostname: "evil.test" }, { ...GOOD, action: "otro" }]) {
      const { login } = await setup({ captcha: bad });
      const r = await login("ana@x.test", PASS, "4.4.4.4", "token-malo");
      assert.equal(r.body.code, "CAPTCHA_REQUIRED");
    }
  });

  it("el bloqueo por intentos sigue vigente con captcha", async () => {
    const { login } = await setup({ captcha: GOOD });
    for (let i = 0; i < 3; i++) await login("ana@x.test", "mala-1234567", "1.1.1.1", `t${i}`);
    assert.equal((await login("ana@x.test", PASS, "1.1.1.1", "t-ok")).status, 429);
  });

  it("en producción createAuth no arranca sin secreto o sin site key de Turnstile", () => {
    const env = process.env as Record<string, string | undefined>;
    const prev = { node: env.NODE_ENV, demo: env.NEXT_PUBLIC_DEMO_MODE };
    env.NODE_ENV = "production";
    delete env.NEXT_PUBLIC_DEMO_MODE;
    try {
      const base = { database: createTestDb().raw, secret: SECRET, baseURL: BASE };
      assert.throws(() => createAuth(base), /Turnstile/);
      assert.throws(() => createAuth({ ...base, turnstileSecret: "s" }), /Turnstile/);
      assert.throws(() => createAuth({ ...base, turnstileSiteKey: "k" }), /Turnstile/);
      assert.ok(createAuth({ ...base, turnstileSecret: "s", turnstileSiteKey: "k" }));
    } finally {
      if (prev.node === undefined) delete env.NODE_ENV; else env.NODE_ENV = prev.node;
      if (prev.demo !== undefined) env.NEXT_PUBLIC_DEMO_MODE = prev.demo;
    }
  });
});

describe("reserva de cupos del mail de recuperación", () => {
  it("un envío rechazado por el tope del mail devuelve el turno de IP y global", async () => {
    const { db } = await setup();
    const t = new Date("2026-12-05T10:00:00Z");
    assert.equal(await claimResetMailQuota(db, "a@x.test", "1.1.1.1", t), true);
    for (let i = 0; i < 5; i++) assert.equal(await claimResetMailQuota(db, "a@x.test", "1.1.1.1", t), false);
    // Solo quedó gastado el primer envío: la IP todavía tiene 2 turnos para otras cuentas.
    assert.equal(await claimResetMailQuota(db, "b@x.test", "1.1.1.1", t), true);
    assert.equal(await claimResetMailQuota(db, "c@x.test", "1.1.1.1", t), true);
    assert.equal(await claimResetMailQuota(db, "d@x.test", "1.1.1.1", t), false);
  });
});
