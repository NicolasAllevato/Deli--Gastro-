/**
 * Matriz de estados de pedidos,
 * equivalentes de G16/G17 (cliente anónimo de Fudo) y actorFromSession.
 */
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createTestDb, seed, actors } from "./helpers/sqlite-d1.ts";
import { actorFromSession, ForbiddenError } from "../src/lib/data/actor.ts";
import * as orders from "../src/lib/data/orders.ts";
import * as fudo from "../src/lib/data/fudo.ts";
import * as catalog from "../src/lib/data/catalog.ts";
import { NEXT_STATUSES } from "../src/lib/orders.ts";

describe("matriz de estados de pedidos", () => {
  let db: ReturnType<typeof createTestDb>;
  beforeEach(() => { db = createTestDb(); seed(db); });

  it("es la misma que NEXT_STATUSES de la app", () => {
    assert.deepEqual(orders.STAFF_TRANSITIONS, NEXT_STATUSES);
  });
  it("el admin no salta estados ni sale de un final", async () => {
    await assert.rejects(orders.setOrderStatus(db, actors.admin, "o-libre", "Finalizados"), orders.InvalidTransitionError);
    await assert.rejects(orders.setOrderStatus(db, actors.admin, "o-ana-1", "Recibidos"), orders.InvalidTransitionError);
    assert.equal(await orders.setOrderStatus(db, actors.admin, "o-libre", "En Camino"), true);
  });
  it("el sistema (Fudo) puede avanzar salteando, nunca retroceder", async () => {
    db.raw.prepare("INSERT INTO orders (id, client_id, status, items_desc) VALUES ('o-new', 'c-ana', 'Recibidos', 'x')").run();
    assert.equal(await orders.setOrderStatus(db, actors.system, "o-new", "Finalizados"), true);
    await assert.rejects(orders.setOrderStatus(db, actors.system, "o-new", "En Camino"), orders.InvalidTransitionError);
  });
  it("pedido inexistente devuelve false", async () => {
    assert.equal(await orders.setOrderStatus(db, actors.admin, "nada", "Cancelado"), false);
  });
});

describe("G16/G17 cliente anónimo de Fudo", () => {
  let db: ReturnType<typeof createTestDb>;
  beforeEach(() => { db = createTestDb(); seed(db); });

  it("mismo nombre y canal → mismo cliente (sin importar mayúsculas)", async () => {
    const a = await fudo.resolveAnonymousClient(db, actors.system, { name: "juan perez", channel: "rappi", newId: "x1" });
    const b = await fudo.resolveAnonymousClient(db, actors.system, { name: "JUAN PEREZ", channel: "rappi", newId: "x2" });
    assert.equal(a, b);
    const c = await fudo.resolveAnonymousClient(db, actors.system, { name: "juan perez", channel: "pedidosya", newId: "x3" });
    assert.notEqual(a, c);
    assert.equal((db.raw.prepare("SELECT name FROM clients WHERE id = ?").get(a) as { name: string }).name, "Juan Perez");
  });
  it("sin nombre se agrupa por tipo de venta; canal desconocido → local", async () => {
    assert.equal(fudo.anonymousClientName("", "TAKEAWAY"), "Sin Nombre · Take Away");
    const id = await fudo.resolveAnonymousClient(db, actors.system, { name: null, channel: "otro", saleType: "DELIVERY", newId: "x4" });
    assert.equal((db.raw.prepare("SELECT channel FROM clients WHERE id = ?").get(id) as { channel: string }).channel, "local");
  });
  it("vincula solo pedidos de Fudo sin cliente", async () => {
    assert.equal(await fudo.linkFudoOrderClient(db, actors.system, { channel: "web", client_id: null }, "y1"), null);
    assert.equal(await fudo.linkFudoOrderClient(db, actors.system, { channel: "fudo", client_id: "c-ana" }, "y2"), "c-ana");
    assert.ok(await fudo.linkFudoOrderClient(db, actors.system, { channel: "fudo", client_id: null, customer_name: "Lu", fudo_source: "morfy" }, "y3"));
  });
  it("nunca expuesto a clientes ni repartidores (G16)", async () => {
    for (const a of [actors.anon, actors.ana, actors.rep1]) {
      await assert.rejects(fudo.resolveAnonymousClient(db, a, { name: "x", newId: "z" }), ForbiddenError);
    }
  });
});

describe("config en D1 (tanda 1)", () => {
  it("listConfig/setConfigMany solo staff y en batch", async () => {
    const db = createTestDb();
    seed(db);
    await assert.rejects(catalog.listConfig(db, actors.ana), ForbiddenError);
    await assert.rejects(catalog.setConfigMany(db, actors.ana, [{ key: "k", value: 1 }]), ForbiddenError);
    await catalog.setConfigMany(db, actors.admin, [{ key: "a", value: { x: 1 } }, { key: "store", value: { open: false } }]);
    // La migración 0023 siembra la config de la docena: este test mira solo las claves que escribe.
    const rows = (await catalog.listConfig(db, actors.admin)).filter((r) => r.key === "a" || r.key === "store");
    assert.deepEqual(rows, [{ key: "a", value: { x: 1 } }, { key: "store", value: { open: false } }]);
  });
});

describe("actorFromSession", () => {
  it("rol desconocido o sin usuario → anon", () => {
    assert.deepEqual(actorFromSession({ userId: "u", role: "superadmin" }), { kind: "anon" });
    assert.deepEqual(actorFromSession({ userId: "", role: "admin" }), { kind: "anon" });
    assert.deepEqual(actorFromSession({ userId: "u", role: "admin" }), { kind: "admin", userId: "u" });
  });
});
