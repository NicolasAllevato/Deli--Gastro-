/**
 * Bienvenida del personal: plantilla con marca, link con vencimiento largo que Better Auth canjea de verdad,
 * repartidores excluidos, y un envío fallido que no rompe el alta.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createTestDb } from "./helpers/sqlite-d1.ts";
import { createAuth } from "../src/lib/data/auth.ts";
import type { Actor } from "../src/lib/data/actor.ts";
import { createStaffUser, updateStaffUser } from "../src/lib/data/staff-users.ts";
import { sendStaffWelcome } from "../src/lib/data/staff-welcome.ts";
import { buildWelcomeEmail, type WelcomeMessage } from "../src/lib/auth/welcome-email.ts";
import { staffAccessOf } from "../src/lib/auth/permissions.ts";
import type { ApiResult, StaffUsersPort } from "../src/lib/staff-users/api.ts";
import type { UserFormState } from "../src/app/admin/usuarios/payload.ts";
import { DEFAULT_PERMISSIONS } from "../src/lib/auth/permissions.ts";

const { createStaffSchema, createStaffUserApi, resendWelcomeApi } = await import("../src/lib/staff-users/api.ts");
const { buildCreateBody, createFormError } = await import("../src/app/admin/usuarios/payload.ts");

const BASE = "https://opsyndely.la-gambeta.com";
const URL_BA = `${BASE}/api/auth/reset-password/abc123?callbackURL=%2Frestablecer`;
const owner = staffAccessOf({ staff_role: "admin" });
const cajero = staffAccessOf({ staff_role: "cajero" });
const actor: Actor = { kind: "admin", userId: "dueno" };

function setup() {
  const db = createTestDb();
  const auth = createAuth({ database: db.raw, secret: crypto.randomUUID() + crypto.randomUUID(), baseURL: BASE });
  const now = new Date().toISOString();
  db.raw
    .prepare(`INSERT INTO "user" (id, name, email, emailVerified, role, staff_role, createdAt, updatedAt) VALUES ('dueno', 'Dueña', 'dueno@local.test', 1, 'admin', 'admin', ?, ?)`)
    .run(now, now);
  return { db, auth };
}

const pending = (db: ReturnType<typeof setup>["db"], id: string) =>
  (db.raw.prepare(`SELECT welcome_pending AS p FROM "user" WHERE id = ?`).get(id) as { p: number }).p;
const tokenCount = (db: ReturnType<typeof setup>["db"]) =>
  (db.raw.prepare(`SELECT count(*) AS n FROM "verification" WHERE identifier LIKE 'reset-password:%'`).get() as { n: number }).n;

describe("buildWelcomeEmail", () => {
  const mail = buildWelcomeEmail({ name: "Rodri", roleLabel: "Cajero", url: URL_BA });

  it("asunto, nombre, rol, botón y login", () => {
    assert.equal(mail.subject, "Bienvenido/a a La Gambeta — creá tu contraseña");
    assert.ok(mail.html.includes("Hola Rodri"));
    assert.ok(mail.html.includes("Cajero"));
    assert.ok(mail.html.includes("Crear mi contraseña"));
    assert.ok(mail.html.includes(`href="${BASE}/login"`));
    assert.ok(mail.text.includes(`Ingreso al panel: ${BASE}/login`));
    assert.ok(mail.html.includes("72 horas") && mail.html.includes("¿Olvidaste tu contraseña?"));
    assert.ok(mail.html.includes("ignorálo"));
  });

  it("marca La Gambeta, sin Opsyn Dely, y link sin recodificar", () => {
    assert.ok(mail.html.includes('alt="La Gambeta"'));
    assert.ok(!/Opsyn Dely/i.test(mail.html + mail.subject + mail.text));
    assert.ok(mail.html.includes('href="https://opsyndely.la-gambeta.com/api/auth/reset-password/abc123?callbackURL=%2Frestablecer"'));
    assert.ok(!mail.html.includes("%25"));
  });

  it("escapa el nombre y descarta links no http(s)", () => {
    const evil = buildWelcomeEmail({ name: "<script>x</script>", roleLabel: "Cajero", url: 'javascript:alert("1")' });
    assert.ok(!evil.html.includes("<script>"));
    assert.ok(!evil.html.includes("javascript:"));
    assert.ok(!evil.text.includes("Ingreso al panel"));
  });
});

describe("sendStaffWelcome", () => {
  it("el link vence en ~72 h y Better Auth lo canjea para fijar la contraseña", async () => {
    const { db, auth } = setup();
    const created = await createStaffUser(db, auth, actor, { name: "Rodri", email: "rodri@local.test", staffRole: "cajero" }, { superOwnerEmail: null });
    assert.ok(created.ok);
    assert.equal(created.value.welcomePending, true);
    const sent: WelcomeMessage[] = [];
    const r = await sendStaffWelcome(db, auth, actor, created.value.id, async (m) => void sent.push(m));
    assert.ok(r.ok);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, "rodri@local.test");
    assert.equal(sent[0].roleLabel, "Cajero");
    const token = /reset-password\/([^?]+)\?callbackURL=%2Frestablecer$/.exec(sent[0].url)?.[1];
    assert.ok(token, sent[0].url);
    const ver = db.raw.prepare(`SELECT expiresAt FROM "verification" WHERE identifier = ?`).get(`reset-password:${token}`) as { expiresAt: string | number };
    const hours = (new Date(ver.expiresAt).getTime() - Date.now()) / 3600_000;
    assert.ok(hours > 71 && hours <= 72, `horas: ${hours}`);

    const reset = await auth.handler(new Request(`${BASE}/api/auth/reset-password`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE, "cf-connecting-ip": "10.8.0.1" },
      body: JSON.stringify({ token, newPassword: "mi-clave-nueva-123" }),
    }));
    assert.equal(reset.status, 200);
    const login = await auth.handler(new Request(`${BASE}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE, "cf-connecting-ip": "10.8.0.2" },
      body: JSON.stringify({ email: "rodri@local.test", password: "mi-clave-nueva-123" }),
    }));
    assert.equal(login.status, 200);
    assert.equal(pending(db, created.value.id), 0, "elegir la contraseña limpia welcome_pending");
    const again = await sendStaffWelcome(db, auth, actor, created.value.id, async () => undefined);
    assert.ok(!again.ok && again.status === 409);
  });

  it("con contraseña propia no se emite token de 72 h (409), ni al crear con contraseña", async () => {
    const { db, auth } = setup();
    const created = await createStaffUser(db, auth, actor, { name: "A", email: "a@local.test", password: "clave-segura-123", staffRole: "cajero" }, { superOwnerEmail: null });
    assert.ok(created.ok && !created.value.welcomePending);
    const r = await sendStaffWelcome(db, auth, actor, created.value.id, async () => assert.fail("no debe enviar"));
    assert.ok(!r.ok && r.status === 409 && /Olvidaste/.test(r.error));
    assert.equal(tokenCount(db), 0);
  });

  it("un reenvío invalida los links anteriores", async () => {
    const { db, auth } = setup();
    const created = await createStaffUser(db, auth, actor, { name: "A", email: "a@local.test", staffRole: "cajero" }, { superOwnerEmail: null });
    assert.ok(created.ok);
    for (let i = 0; i < 3; i++) await sendStaffWelcome(db, auth, actor, created.value.id, async () => undefined);
    assert.equal(tokenCount(db), 1);
  });

  it("si falla el envío se borra el token y el error se propaga", async () => {
    const { db, auth } = setup();
    const created = await createStaffUser(db, auth, actor, { name: "A", email: "a@local.test", staffRole: "cajero" }, { superOwnerEmail: null });
    assert.ok(created.ok);
    await assert.rejects(sendStaffWelcome(db, auth, actor, created.value.id, async () => { throw new Error("sin proveedor"); }), /sin proveedor/);
    assert.equal(tokenCount(db), 0);
    assert.equal(pending(db, created.value.id), 1, "sigue pendiente para reenviar");
  });

  it("bloquear o fijar contraseña desde el admin anula los links abiertos", async () => {
    const { db, auth } = setup();
    for (const patch of [{ banned: true }, { password: "otra-clave-segura-1" }]) {
      const created = await createStaffUser(db, auth, actor, { name: "A", email: `a${tokenCount(db)}${Math.random()}@local.test`, staffRole: "cajero" }, { superOwnerEmail: null });
      assert.ok(created.ok);
      await sendStaffWelcome(db, auth, actor, created.value.id, async () => undefined);
      assert.equal(tokenCount(db), 1);
      assert.ok((await updateStaffUser(db, auth, actor, created.value.id, patch, { superOwnerEmail: null })).ok);
      assert.equal(tokenCount(db), 0);
    }
  });

  it("aplica las reglas de edición: no a uno mismo, ni a otro dueño sin ser el principal, ni a quien no es dueño quien llama", async () => {
    const { db, auth } = setup();
    const now = new Date().toISOString();
    const ins = db.raw.prepare(`INSERT INTO "user" (id, name, email, emailVerified, role, staff_role, welcome_pending, createdAt, updatedAt) VALUES (?, ?, ?, 1, 'admin', ?, 1, ?, ?)`);
    ins.run("otro", "Otro", "otro@local.test", "admin", now, now);
    ins.run("caj", "Caj", "caj@local.test", "cajero", now, now);
    const noop = async () => undefined;
    const self = await sendStaffWelcome(db, auth, actor, "dueno", noop, { superOwnerEmail: "dueno@local.test" });
    assert.ok(!self.ok && self.status === 400);
    // dueño no principal sobre otro dueño
    ins.run("d2", "D2", "d2@local.test", "admin", now, now);
    const notSuper = await sendStaffWelcome(db, auth, { kind: "admin", userId: "d2" }, "otro", noop, { superOwnerEmail: "dueno@local.test" });
    assert.ok(!notSuper.ok && notSuper.status === 403);
    // sin dueño principal configurado nadie toca a otro dueño
    const noSuper = await sendStaffWelcome(db, auth, actor, "otro", noop, { superOwnerEmail: null });
    assert.ok(!noSuper.ok && noSuper.status === 403);
    // el principal sí puede; y sobre un cajero cualquier dueño
    assert.ok((await sendStaffWelcome(db, auth, actor, "otro", noop, { superOwnerEmail: "dueno@local.test" })).ok);
    assert.ok((await sendStaffWelcome(db, auth, { kind: "admin", userId: "d2" }, "caj", noop, { superOwnerEmail: "dueno@local.test" })).ok);
    // quien llama sin ser dueño
    ins.run("ger", "Ger", "ger@local.test", "gerente", now, now);
    const ger = await sendStaffWelcome(db, auth, { kind: "admin", userId: "ger" }, "caj", noop, { superOwnerEmail: "dueno@local.test" });
    assert.ok(!ger.ok && ger.status === 403);
  });

  it("no manda a repartidores, clientes ni bloqueados", async () => {
    const { db, auth } = setup();
    const now = new Date().toISOString();
    const ins = db.raw.prepare(`INSERT INTO "user" (id, name, email, emailVerified, role, staff_role, banned, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)`);
    ins.run("rep", "Rep", "rep@repartidor.invalid", "repartidor", null, 0, now, now);
    ins.run("cli", "Cli", "cli@x.test", "cliente", null, 0, now, now);
    ins.run("blk", "Blk", "blk@x.test", "admin", "cajero", 1, now, now);
    const sent: WelcomeMessage[] = [];
    const mailer = async (m: WelcomeMessage) => void sent.push(m);
    const rep = await sendStaffWelcome(db, auth, actor, "rep", mailer);
    assert.ok(!rep.ok && rep.status === 400);
    const cli = await sendStaffWelcome(db, auth, actor, "cli", mailer);
    assert.ok(!cli.ok && cli.status === 404);
    const blk = await sendStaffWelcome(db, auth, actor, "blk", mailer);
    assert.ok(!blk.ok && blk.status === 400);
    const none = await sendStaffWelcome(db, auth, actor, "nadie", mailer);
    assert.ok(!none.ok && none.status === 404);
    assert.equal(sent.length, 0);
    const tokens = db.raw.prepare(`SELECT count(*) AS n FROM "verification"`).get() as { n: number };
    assert.equal(tokens.n, 0, "no se emitió ningún token");
  });
});

describe("API de alta con bienvenida", () => {
  function portWith(sendWelcome: StaffUsersPort<Actor>["sendWelcome"]) {
    const { db, auth } = setup();
    const port: StaffUsersPort<Actor> = {
      list: async () => { throw new Error("no usado"); },
      create: (a, input) => createStaffUser(db, auth, a, input, { superOwnerEmail: null }),
      update: async () => { throw new Error("no usado"); },
      sendWelcome,
    };
    return { db, port };
  }
  const body = { name: "Rodri", email: "rodri@local.test", staff_role: "cajero", send_welcome: true };

  it("sin contraseña y con bienvenida: crea, manda y avisa 'sent'", async () => {
    const calls: string[] = [];
    const { port } = portWith(async (_a, id) => (calls.push(id), { ok: true }));
    const r = await createStaffUserApi(port, owner, actor, body);
    assert.equal(r.status, 201);
    assert.equal((r.body as { welcome: string }).welcome, "sent");
    assert.equal(calls.length, 1);
  });

  it("si el envío falla (tira o rechaza), el usuario se crea igual y avisa 'failed'", async () => {
    const failures: StaffUsersPort<Actor>["sendWelcome"][] = [
      async () => { throw new Error("sin proveedor"); },
      async () => ({ ok: false, status: 400, error: "x" }),
    ];
    for (const impl of failures) {
      const { port, db } = portWith(impl);
      const res: ApiResult = await createStaffUserApi(port, owner, actor, body);
      assert.equal(res.status, 201);
      assert.equal((res.body as { welcome: string }).welcome, "failed");
      assert.ok(db.raw.prepare(`SELECT id FROM "user" WHERE email = 'rodri@local.test'`).get());
    }
  });

  it("sin contraseña y sin bienvenida: 400; con contraseña no manda nada", async () => {
    let calls = 0;
    const { port } = portWith(async () => (calls++, { ok: true }));
    const bad = await createStaffUserApi(port, owner, actor, { name: "A", email: "a@local.test", staff_role: "cajero" });
    assert.equal(bad.status, 400);
    const withPw = await createStaffUserApi(port, owner, actor, { name: "A", email: "a@local.test", staff_role: "cajero", password: "clave-segura-123" });
    assert.equal(withPw.status, 201);
    assert.equal((withPw.body as { welcome?: string }).welcome, undefined);
    assert.equal(calls, 0);
    assert.ok(!createStaffSchema.safeParse({ name: "A", email: "a@local.test", staff_role: "cajero", send_welcome: false }).success);
    const both = await createStaffUserApi(port, owner, actor, { name: "B", email: "b@local.test", staff_role: "cajero", password: "clave-segura-123", send_welcome: true });
    assert.equal(both.status, 400);
  });

  it("reenvío: solo dueño, id válido, 502 si falla el envío", async () => {
    const { port } = portWith(async () => ({ ok: true }));
    assert.equal((await resendWelcomeApi(port, cajero, actor, "dueno")).status, 403);
    assert.equal((await resendWelcomeApi(port, owner, actor, "../x")).status, 400);
    assert.equal((await resendWelcomeApi(port, owner, actor, "dueno")).status, 200);
    const failing = portWith(async () => { throw new Error("boom"); });
    assert.equal((await resendWelcomeApi(failing.port, owner, actor, "dueno")).status, 502);
  });
});

describe("formulario de alta", () => {
  const form: UserFormState = {
    name: " Rodri ", email: "r@local.test", password: "", currentPassword: "", role: "cajero",
    permissions: DEFAULT_PERMISSIONS.cajero, banned: false, sendWelcome: true,
  };

  it("con bienvenida no exige contraseña y no la manda", () => {
    assert.equal(createFormError(form), null);
    const b = buildCreateBody(form);
    assert.equal(b.send_welcome, true);
    assert.ok(!("password" in b));
  });

  it("sin bienvenida exige contraseña de largo mínimo y la manda", () => {
    const manual = { ...form, sendWelcome: false };
    assert.match(createFormError(manual) ?? "", /al menos 10/);
    const ok = { ...manual, password: "clave-segura-123" };
    assert.equal(createFormError(ok), null);
    const b = buildCreateBody(ok);
    assert.equal(b.password, "clave-segura-123");
    assert.ok(!("send_welcome" in b));
  });
});
