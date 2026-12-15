/** Alta pública de clientes: validación, ficha en `clients`, rol cliente, sin enumeración. El correo es siempre un sender simulado. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTestDb } from "./helpers/sqlite-d1.ts";
import { createAuth } from "../src/lib/data/auth.ts";
import { registerClient, purgeStaleUnverified } from "../src/lib/data/client-signup.ts";
import { withMinDuration } from "../src/lib/clients/min-duration.ts";
import { clientSignupSchema, normalizeArPhone } from "../src/lib/clients/signup-schema.ts";
import { verifyTurnstile } from "../src/lib/auth/turnstile.ts";
import { signupRequestRejection } from "../src/lib/clients/signup-guard.ts";

const BASE = "https://opsyndely.la-gambeta.com";
const SECRET = crypto.randomUUID() + crypto.randomUUID();

const valid = {
  nombre: "Ana",
  apellido: "Pérez",
  telefono: "11 5619-4690",
  calle: "Thames",
  altura: "856",
  piso: "3",
  depto: "B",
  localidad: "CABA",
  email: "Ana@Example.test",
  password: "clave-segura-123",
  terminos: true as const,
};

function setup() {
  const db = createTestDb();
  const sent: Array<{ to: string; url: string }> = [];
  const resets: Array<{ to: string; url: string }> = [];
  const auth = createAuth({
    sendResetPassword: async (to, url) => {
      resets.push({ to, url });
    },
    database: db.raw,
    secret: SECRET,
    baseURL: BASE,
    allowSignUp: true,
    requireEmailVerification: true,
    sendVerificationEmail: async (to, url) => {
      sent.push({ to, url });
    },
  });
  return { db, auth, sent, resets };
}

describe("validación del alta", () => {
  it("acepta datos válidos y normaliza el email", () => {
    const r = clientSignupSchema.safeParse(valid);
    assert.ok(r.success);
    assert.equal(r.data.email, "ana@example.test");
  });

  it("rechaza sin términos, contraseña corta, email o teléfono inválidos", () => {
    for (const patch of [{ terminos: false }, { password: "corta" }, { email: "no-es-mail" }, { telefono: "123" }, { nombre: "  " }, { calle: "x" }, { altura: "" }, { altura: "abc" }, { localidad: "" }]) {
      assert.equal(clientSignupSchema.safeParse({ ...valid, ...patch }).success, false, JSON.stringify(patch));
    }
  });

  it("normaliza teléfonos argentinos a +549 + 10 dígitos", () => {
    assert.equal(normalizeArPhone("11 5619-4690"), "+5491156194690");
    assert.equal(normalizeArPhone("011 5619-4690"), "+5491156194690");
    assert.equal(normalizeArPhone("+54 9 11 5619-4690"), "+5491156194690");
    assert.equal(normalizeArPhone("5619"), null);
  });
});

describe("registerClient", () => {
  it("crea cuenta de rol cliente sin verificar, su ficha y manda el mail simulado", async () => {
    const { db, auth, sent } = setup();
    const r = await registerClient(db, auth, clientSignupSchema.parse(valid));
    assert.deepEqual(r, { ok: true });
    const user = db.raw.prepare(`SELECT id, role, emailVerified, staff_role, permissions FROM "user" WHERE email = 'ana@example.test'`).get() as Record<string, unknown>;
    assert.equal(user.role, "cliente");
    assert.equal(user.emailVerified, 0);
    assert.equal(user.staff_role, null);
    assert.equal(user.permissions, null);
    const client = db.raw.prepare(`SELECT * FROM clients WHERE user_id = ?`).get(user.id as string) as Record<string, unknown>;
    assert.equal(client.name, "Ana Pérez");
    assert.equal(client.phone, "+5491156194690");
    assert.equal(client.phone_digits, "1156194690");
    assert.equal(client.address, "Thames 856, Piso 3, Depto B, CABA");
    assert.deepEqual(
      [client.address_street, client.address_number, client.address_floor, client.address_locality],
      ["Thames", "856", "Piso 3, Depto B", "CABA"],
    );
    assert.equal(client.source, "app");
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, "ana@example.test");
  });

  it("no se puede ingresar hasta confirmar el mail", async () => {
    const { db, auth } = setup();
    await registerClient(db, auth, clientSignupSchema.parse(valid));
    const res = await auth.handler(
      new Request(`${BASE}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE, "cf-connecting-ip": "3.3.3.3" },
        body: JSON.stringify({ email: "ana@example.test", password: valid.password }),
      }),
    );
    assert.equal(res.status, 403);
  });

  it("un email ya registrado responde igual, no duplica ficha ni manda otro mail", async () => {
    const { db, auth, sent } = setup();
    await registerClient(db, auth, clientSignupSchema.parse(valid));
    const again = await registerClient(db, auth, clientSignupSchema.parse({ ...valid, telefono: "11 4444-0000" }));
    assert.deepEqual(again, { ok: true });
    assert.equal((db.raw.prepare(`SELECT COUNT(*) AS n FROM clients`).get() as { n: number }).n, 1);
    assert.equal((db.raw.prepare(`SELECT COUNT(*) AS n FROM "user"`).get() as { n: number }).n, 1);
    assert.equal(sent.length, 1);
  });

  it("el mail de confirmación sale después de crear la ficha", async () => {
    const { db, auth, sent } = setup();
    const seenAtSend: number[] = [];
    db.raw.exec(`CREATE TABLE IF NOT EXISTS _probe (n INTEGER)`);
    const original = auth.api.sendVerificationEmail;
    (auth.api as { sendVerificationEmail: typeof original }).sendVerificationEmail = ((...args: Parameters<typeof original>) => {
      seenAtSend.push((db.raw.prepare(`SELECT COUNT(*) AS n FROM clients`).get() as { n: number }).n);
      return original(...args);
    }) as typeof original;
    await registerClient(db, auth, clientSignupSchema.parse(valid));
    assert.deepEqual(seenAtSend, [1]);
    assert.equal(sent.length, 1);
  });

  it("si falla la ficha no sale ningún mail", async () => {
    const { db, auth, sent } = setup();
    db.raw.exec(`CREATE TRIGGER clients_fail2 BEFORE INSERT ON clients BEGIN SELECT RAISE(ABORT, 'falla simulada'); END;`);
    const r = await registerClient(db, auth, clientSignupSchema.parse(valid));
    assert.equal(r.ok, false);
    assert.equal(sent.length, 0);
  });

  it("con background el envío sale de la respuesta; sin él se espera", async () => {
    const { db, auth, sent } = setup();
    const queued: Promise<unknown>[] = [];
    await registerClient(db, auth, clientSignupSchema.parse(valid), { background: (p) => void queued.push(p) });
    assert.equal(queued.length, 1);
    await Promise.all(queued);
    assert.equal(sent.length, 1);

    const second = setup();
    await registerClient(second.db, second.auth, clientSignupSchema.parse(valid));
    assert.equal(second.sent.length, 1, "sin background ya salió al volver");
  });

  it("no vincula fichas existentes con el mismo teléfono (ni de Fudo)", async () => {
    const { db, auth } = setup();
    db.raw
      .prepare(`INSERT INTO clients (id, name, phone, phone_digits, source, fudo_customer_id) VALUES ('f1', 'Cliente Fudo', '+5491156194690', '1156194690', 'fudo', 77)`)
      .run();
    await registerClient(db, auth, clientSignupSchema.parse(valid));
    const fudo = db.raw.prepare(`SELECT user_id FROM clients WHERE id = 'f1'`).get() as { user_id: string | null };
    assert.equal(fudo.user_id, null);
    assert.equal((db.raw.prepare(`SELECT COUNT(*) AS n FROM clients`).get() as { n: number }).n, 2);
  });

  it("no puede crear personal: role/staff_role/permissions del cuerpo se ignoran", async () => {
    const { db, auth } = setup();
    const res = await auth.handler(
      new Request(`${BASE}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE, "cf-connecting-ip": "4.4.4.4" },
        body: JSON.stringify({ email: "x@example.test", password: valid.password, name: "X", role: "admin", staff_role: "gerente", permissions: "{}" }),
      }),
    );
    // La instancia del test deja el alta abierta para probar el techo: aun así los campos privilegiados no entran.
    assert.ok(res.status === 200 || res.status === 400 || res.status === 422);
    const row = db.raw.prepare(`SELECT role, staff_role, permissions FROM "user" WHERE email = 'x@example.test'`).get() as Record<string, unknown> | undefined;
    if (row) assert.deepEqual({ ...row }, { role: "cliente", staff_role: null, permissions: null });
  });

  it("si falla la ficha se deshace la cuenta", async () => {
    const { db, auth } = setup();
    db.raw.exec(`CREATE TRIGGER clients_fail BEFORE INSERT ON clients BEGIN SELECT RAISE(ABORT, 'falla simulada'); END;`);
    const r = await registerClient(db, auth, clientSignupSchema.parse(valid));
    assert.equal(r.ok, false);
    assert.equal((db.raw.prepare(`SELECT COUNT(*) AS n FROM "user"`).get() as { n: number }).n, 0);
  });
});

describe("toma de cuenta previa", () => {
  const confirmUrl = (url: string) => url.replace(BASE, "");

  it("al confirmar el mail no hay sesión, la contraseña del alta deja de servir y se manda el link para elegir otra", async () => {
    const { db, auth, sent, resets } = setup();
    await registerClient(db, auth, clientSignupSchema.parse(valid));
    const res = await auth.handler(new Request(sent[0].url, { headers: { origin: BASE } }));
    assert.ok(res.status === 302 || res.status === 200, `status ${res.status}`);
    assert.ok(!(res.headers.get("set-cookie") ?? "").includes("session_token"), "sin sesión automática");
    assert.equal((db.raw.prepare(`SELECT emailVerified AS v FROM "user"`).get() as { v: number }).v, 1);
    assert.equal((db.raw.prepare(`SELECT COUNT(*) AS n FROM session`).get() as { n: number }).n, 0);
    const login = await auth.handler(
      new Request(`${BASE}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE, "cf-connecting-ip": "5.5.5.5" },
        body: JSON.stringify({ email: "ana@example.test", password: valid.password }),
      }),
    );
    assert.notEqual(login.status, 200, "la contraseña del alta ya no entra");
    assert.equal(resets.length, 1);
    assert.equal(resets[0].to, "ana@example.test");
    void confirmUrl;
  });

  it("una cuenta sin confirmar de más de 1 h se purga al volver a registrarse; una reciente no", async () => {
    const { db, auth, sent } = setup();
    await registerClient(db, auth, clientSignupSchema.parse(valid));
    await registerClient(db, auth, clientSignupSchema.parse({ ...valid, password: "otra-clave-larga-1" }));
    assert.equal(sent.length, 1, "reciente: sigue la primera, no hay segunda cuenta");

    db.raw.prepare(`UPDATE "user" SET createdAt = ?`).run(new Date(Date.now() - 2 * 3600_000).toISOString());
    await registerClient(db, auth, clientSignupSchema.parse({ ...valid, password: "otra-clave-larga-1" }));
    assert.equal(sent.length, 2, "vencida: se purgó y se creó de nuevo");
    assert.equal((db.raw.prepare(`SELECT COUNT(*) AS n FROM "user"`).get() as { n: number }).n, 1);
    assert.equal((db.raw.prepare(`SELECT COUNT(*) AS n FROM clients`).get() as { n: number }).n, 1);
  });

  it("la purga no toca cuentas confirmadas ni personal", async () => {
    const { db, auth } = setup();
    await registerClient(db, auth, clientSignupSchema.parse(valid));
    db.raw.prepare(`UPDATE "user" SET emailVerified = 1, createdAt = ?`).run(new Date(Date.now() - 5 * 3600_000).toISOString());
    await purgeStaleUnverified(db, "ana@example.test");
    assert.equal((db.raw.prepare(`SELECT COUNT(*) AS n FROM "user"`).get() as { n: number }).n, 1);
  });
});

describe("instancia del catch-all", () => {
  it("sin allowSignUp el alta está deshabilitada", async () => {
    const db = createTestDb();
    const auth = createAuth({ database: db.raw, secret: SECRET, baseURL: BASE, requireEmailVerification: true });
    const res = await auth.handler(
      new Request(`${BASE}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE, "cf-connecting-ip": "6.6.6.6" },
        body: JSON.stringify({ email: "z@example.test", password: valid.password, name: "Z" }),
      }),
    );
    assert.ok(res.status >= 400);
    assert.equal((db.raw.prepare(`SELECT COUNT(*) AS n FROM "user"`).get() as { n: number }).n, 0);
  });
});

describe("piso de duración", () => {
  it("no devuelve antes del mínimo aunque la función sea rápida", async () => {
    const t0 = Date.now();
    const v = await withMinDuration(60, async () => "ok");
    assert.equal(v, "ok");
    assert.ok(Date.now() - t0 >= 55);
  });
  it("también espera cuando la función falla", async () => {
    const t0 = Date.now();
    await assert.rejects(withMinDuration(60, async () => { throw new Error("x"); }));
    assert.ok(Date.now() - t0 >= 55);
  });
});

describe("guardas de la ruta de registro", () => {
  const h = (init: Record<string, string>) => new Headers(init);
  it("rechaza orígenes cruzados con 403", () => {
    assert.equal(signupRequestRejection(h({ "content-type": "application/json", "sec-fetch-site": "cross-site" }), "POST")?.status, 403);
    assert.equal(signupRequestRejection(h({ "content-type": "application/json", origin: "https://malo.test", host: "opsyndely.la-gambeta.com" }), "POST")?.status, 403);
  });
  it("exige Content-Type application/json (415)", () => {
    assert.equal(signupRequestRejection(h({ "sec-fetch-site": "same-origin", "content-type": "text/plain" }), "POST")?.status, 415);
    assert.equal(signupRequestRejection(h({ "sec-fetch-site": "same-origin" }), "POST")?.status, 415);
  });
  it("deja pasar el mismo origen con JSON", () => {
    assert.equal(signupRequestRejection(h({ "sec-fetch-site": "same-origin", "content-type": "application/json; charset=utf-8" }), "POST"), null);
  });
});

describe("Turnstile", () => {
  const okFetch = (success: boolean): typeof fetch => (async () => new Response(JSON.stringify({ success }), { status: 200 })) as typeof fetch;

  it("sin secreto: abierto en desarrollo/tests, CERRADO en producción", async () => {
    assert.equal(await verifyTurnstile(undefined, null, null, fetch, "development"), true);
    assert.equal(await verifyTurnstile(undefined, null, null, fetch, "test"), true);
    assert.equal(await verifyTurnstile(undefined, "token", null, fetch, "production"), false);
  });
  it("con secreto exige token válido", async () => {
    assert.equal(await verifyTurnstile("s", null, null, okFetch(true)), false);
    assert.equal(await verifyTurnstile("s", "t", "1.1.1.1", okFetch(true)), true);
    assert.equal(await verifyTurnstile("s", "t", null, okFetch(false)), false);
  });
  it("un fallo de red cuenta como rechazo", async () => {
    const boom = (async () => {
      throw new Error("red");
    }) as typeof fetch;
    assert.equal(await verifyTurnstile("s", "t", null, boom), false);
  });
});
