/** Alta pública de clientes: validación, ficha en `clients`, rol cliente, sin enumeración. El correo es siempre un sender simulado. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTestDb } from "./helpers/sqlite-d1.ts";
import { createAuth } from "../src/lib/data/auth.ts";
import { registerClient } from "../src/lib/data/client-signup.ts";
import { clientSignupSchema, normalizeArPhone } from "../src/lib/clients/signup-schema.ts";
import { verifyTurnstile } from "../src/lib/auth/turnstile.ts";

const BASE = "https://opsyndely.la-gambeta.com";
const SECRET = crypto.randomUUID() + crypto.randomUUID();

const valid = {
  nombre: "Ana",
  apellido: "Pérez",
  telefono: "11 5619-4690",
  direccion: "Thames 856, CABA",
  email: "Ana@Example.test",
  password: "clave-segura-123",
  terminos: true as const,
};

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

describe("validación del alta", () => {
  it("acepta datos válidos y normaliza el email", () => {
    const r = clientSignupSchema.safeParse(valid);
    assert.ok(r.success);
    assert.equal(r.data.email, "ana@example.test");
  });

  it("rechaza sin términos, contraseña corta, email o teléfono inválidos", () => {
    for (const patch of [{ terminos: false }, { password: "corta" }, { email: "no-es-mail" }, { telefono: "123" }, { nombre: "  " }, { direccion: "x" }]) {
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
    assert.equal(client.address, "Thames 856, CABA");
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

describe("Turnstile", () => {
  const okFetch = (success: boolean): typeof fetch => (async () => new Response(JSON.stringify({ success }), { status: 200 })) as typeof fetch;

  it("sin secreto no se exige", async () => {
    assert.equal(await verifyTurnstile(undefined, null, null), true);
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
