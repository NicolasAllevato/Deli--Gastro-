/**
 * Los pedidos y las habilitaciones de un repartidor se ubican por usuario (`courier_user_id`), no por nombre.
 * Corre la lógica real contra D1 (sqlite con el esquema real); el nombre solo se muestra.
 */
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createTestDb, seed, actors } from "./helpers/sqlite-d1.ts";
import { executeD1Plan, type Plan } from "../src/lib/data/plan-sql.ts";

delete process.env.NEXT_PUBLIC_DEMO_MODE;

const { createFakeClient } = await import("../src/lib/demo/fake-client.ts");
const { resolveCourierChange, autoPickCourier } = await import("../src/lib/courier-assign-server.ts");
const { renameCourier } = await import("../src/lib/courier-pins.ts");
const { shiftDay } = await import("../src/lib/courier-shift-day.ts");

const NOW = new Date();
const TODAY = shiftDay(NOW);

let sqlite: ReturnType<typeof createTestDb>;
let client: ReturnType<typeof createFakeClient>;

function shift(id: string, userId: string, name: string, status = "approved") {
  sqlite.raw.prepare("INSERT INTO courier_shifts (id, user_id, courier_name, shift_day, status) VALUES (?, ?, ?, ?, ?)").run(id, userId, name, TODAY, status);
}

beforeEach(() => {
  sqlite = createTestDb();
  seed(sqlite);
  client = createFakeClient({
    execute: (plan) => executeD1Plan(sqlite, actors.system, plan as unknown as Plan),
    getUser: async () => null,
    signIn: async () => ({ error: { message: "no" } }),
    signOut: async () => {},
  });
});

const libre = { courier_user_id: null, courier_name: null };
const admin = { id: "u-admin", name: "Local" };

describe("el admin asigna por nombre y el servidor guarda el usuario", () => {
  it("asigna: quedan courier_name y courier_user_id", async () => {
    shift("s1", "u-rep1", "Rep Uno");
    const change = await resolveCourierChange(client, { role: "admin", self: { userId: admin.id, name: admin.name }, requested: "Rep Uno", current: libre });
    assert.deepEqual(change, { ok: true, fields: { courier_name: "Rep Uno", courier_user_id: "u-rep1" } });
  });

  it("desasignar limpia los dos campos", async () => {
    const change = await resolveCourierChange(client, { role: "admin", self: { userId: admin.id, name: admin.name }, requested: null, current: { courier_user_id: "u-rep1", courier_name: "Rep Uno" } });
    assert.deepEqual(change, { ok: true, fields: { courier_name: null, courier_user_id: null } });
  });

  it("dos habilitados con el mismo nombre: 409 con mensaje claro, no se adivina", async () => {
    shift("s1", "u-rep1", "Rep Uno");
    shift("s2", "u-rep2", "Rep Uno");
    const change = await resolveCourierChange(client, { role: "admin", self: { userId: admin.id, name: admin.name }, requested: "Rep Uno", current: libre });
    assert.equal(change.ok, false);
    assert.ok(!change.ok && change.status === 409 && /más de un repartidor/.test(change.error));
  });

  it("un nombre sin habilitación hoy da 409 como siempre", async () => {
    shift("s1", "u-rep1", "Rep Uno", "rejected");
    const change = await resolveCourierChange(client, { role: "admin", self: { userId: admin.id, name: admin.name }, requested: "Rep Uno", current: libre });
    assert.deepEqual(change, { ok: false, status: 409, error: "Rep Uno no está habilitado hoy." });
  });

  it("reenviar el mismo nombre ya asignado con usuario no exige habilitación y conserva el usuario", async () => {
    const change = await resolveCourierChange(client, { role: "admin", self: { userId: admin.id, name: admin.name }, requested: "Rep Uno", current: { courier_user_id: "u-rep1", courier_name: "Rep Uno" } });
    assert.deepEqual(change, { ok: true, fields: { courier_name: "Rep Uno", courier_user_id: "u-rep1" } });
  });

  it("un pedido huérfano (nombre sin usuario) solo se reasigna a un habilitado, aun pidiendo el mismo nombre", async () => {
    const orphan = { courier_user_id: null, courier_name: "Rep Uno" };
    const blocked = await resolveCourierChange(client, { role: "admin", self: { userId: admin.id, name: admin.name }, requested: "Rep Uno", current: orphan });
    assert.ok(!blocked.ok && blocked.status === 409);
    shift("s1", "u-rep1", "Rep Uno");
    const ok = await resolveCourierChange(client, { role: "admin", self: { userId: admin.id, name: admin.name }, requested: "Rep Uno", current: orphan });
    assert.deepEqual(ok, { ok: true, fields: { courier_name: "Rep Uno", courier_user_id: "u-rep1" } });
  });
});

describe("el repartidor se asigna a sí mismo con su usuario de la sesión", () => {
  const self = { userId: "u-rep2", name: "Rep Dos" };

  it("tomar escribe el id de la sesión aunque el nombre coincida con el de otro", async () => {
    shift("s2", "u-rep2", "Rep Dos");
    const change = await resolveCourierChange(client, { role: "repartidor", self, requested: "Rep Dos", current: libre });
    assert.deepEqual(change, { ok: true, fields: { courier_name: "Rep Dos", courier_user_id: "u-rep2" } });
  });

  it("sin habilitación hoy no toma: 403", async () => {
    const change = await resolveCourierChange(client, { role: "repartidor", self, requested: "Rep Dos", current: libre });
    assert.deepEqual(change, { ok: false, status: 403, error: "El local todavía no te habilitó hoy." });
  });

  it("un homónimo habilitado no habilita a otro usuario con el mismo nombre", async () => {
    shift("s1", "u-rep1", "Rep Dos");
    const change = await resolveCourierChange(client, { role: "repartidor", self, requested: "Rep Dos", current: libre });
    assert.ok(!change.ok && change.status === 403);
  });

  it("entregar lo que ya lleva no pide habilitación ni cambia los campos", async () => {
    const change = await resolveCourierChange(client, { role: "repartidor", self, requested: undefined, current: { courier_user_id: "u-rep2", courier_name: "Rep Dos" } });
    assert.deepEqual(change, { ok: true, fields: {} });
  });
});

describe("asignación automática", () => {
  it("devuelve el usuario y cuenta la carga por usuario, no por nombre", async () => {
    shift("s1", "u-rep1", "Rep Uno");
    shift("s2", "u-rep2", "Rep Dos");
    // Rep Uno ya tiene un pedido en camino (o-ana-2) y Rep Dos otro (o-beto-1): empatan.
    // Un pedido huérfano con el nombre de Rep Dos no le suma carga.
    sqlite.raw.prepare("INSERT INTO orders (id, client_id, status, items_desc, total_cents, courier_user_id, courier_name) VALUES ('o-h', 'c-ana', 'En Camino', 'x', 100, NULL, 'Rep Dos')").run();
    sqlite.raw.prepare("INSERT INTO orders (id, client_id, status, items_desc, total_cents, courier_user_id, courier_name) VALUES ('o-u1', 'c-ana', 'En Preparación', 'x', 100, 'u-rep1', 'Rep Uno')").run();
    assert.deepEqual(await autoPickCourier(client, NOW), { userId: "u-rep2", name: "Rep Dos" });
  });

  it("sin habilitados no asigna", async () => {
    assert.equal(await autoPickCourier(client, NOW), null);
  });
});

describe("renombrar a un repartidor mueve sus pedidos y su turno por usuario", () => {
  const auth = { rename: async () => null, createUser: async () => ({ id: "x" }), setBlocked: async () => null };

  it("cambia el nombre de sus pedidos en curso y su turno; no toca los de un homónimo ni los huérfanos", async () => {
    shift("s1", "u-rep1", "Rep Uno");
    sqlite.raw.prepare("INSERT INTO orders (id, client_id, status, items_desc, total_cents, courier_user_id, courier_name) VALUES ('o-homonimo', 'c-ana', 'En Camino', 'x', 100, 'u-rep2', 'Rep Uno')").run();
    sqlite.raw.prepare("INSERT INTO orders (id, client_id, status, items_desc, total_cents, courier_user_id, courier_name) VALUES ('o-huerfano', 'c-ana', 'En Camino', 'x', 100, NULL, 'Rep Uno')").run();
    const res = await renameCourier(client, auth, "u-rep1", "Rep Uno Gómez");
    assert.ok(res.ok);
    const names = (id: string) => (sqlite.raw.prepare("SELECT courier_name, courier_user_id FROM orders WHERE id = ?").get(id) as Record<string, unknown>);
    assert.deepEqual({ ...names("o-ana-2") }, { courier_name: "Rep Uno Gómez", courier_user_id: "u-rep1" });
    assert.deepEqual({ ...names("o-homonimo") }, { courier_name: "Rep Uno", courier_user_id: "u-rep2" });
    assert.deepEqual({ ...names("o-huerfano") }, { courier_name: "Rep Uno", courier_user_id: null });
    const turno = sqlite.raw.prepare("SELECT courier_name FROM courier_shifts WHERE user_id = 'u-rep1'").get() as { courier_name: string };
    assert.equal(turno.courier_name, "Rep Uno Gómez");
  });
});
