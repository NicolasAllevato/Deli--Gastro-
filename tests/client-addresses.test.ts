/**
 * «Mis direcciones» (migración 0043) sobre D1 real (node:sqlite): dueño, tope de 5, una sola principal, espejo en la ficha,
 * borrado de la principal, duplicados, preferencia de pago y relleno de la migración.
 */
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { createTestDb, seed, actors } from "./helpers/sqlite-d1.ts";
import { ForbiddenError } from "../src/lib/data/actor.ts";
import * as addr from "../src/lib/data/client-addresses.ts";
import { setOwnPreferredPayment, getOwnProfile } from "../src/lib/data/clients.ts";
import { MAX_SAVED_ADDRESSES } from "../src/lib/client-addresses-schema.ts";

type Db = ReturnType<typeof createTestDb>;
let db: Db;
beforeEach(() => {
  db = createTestDb();
  seed(db);
});

const form = (n: number, over: Record<string, string> = {}) => ({ street: "Piedras", number: String(n), floor: "", between: "", locality: "Lanús", notes: "", ...over });
const create = (n: number, over: Partial<addr.NewAddress> = {}, actor: typeof actors.ana | typeof actors.beto = actors.ana) =>
  addr.createOwnAddress(db, actor, { form: form(n), lat: -34.7 + n / 1000, lng: -58.39, ...over });
const rows = (clientId = "c-ana") => db.raw.prepare("SELECT * FROM client_addresses WHERE client_id = ? ORDER BY rowid").all(clientId) as Record<string, unknown>[];
const ficha = (id = "c-ana") => db.raw.prepare("SELECT address, address_street, address_number, address_floor, address_locality, address_lat, address_lng FROM clients WHERE id = ?").get(id) as Record<string, unknown>;
const defaults = (clientId = "c-ana") => rows(clientId).filter((r) => r.is_default === 1);

async function made(n: number, over: Partial<addr.NewAddress> = {}) {
  const r = await create(n, over);
  assert.ok(r.ok, "se esperaba crear la dirección");
  return r.ok ? r.address : (undefined as never);
}

describe("solo el cliente usa sus direcciones", () => {
  it("anon, repartidor, admin y sistema se rechazan", async () => {
    for (const a of [actors.anon, actors.rep1, actors.admin, actors.system]) {
      await assert.rejects(addr.listOwnAddresses(db, a), ForbiddenError);
      await assert.rejects(addr.createOwnAddress(db, a, { form: form(1), lat: -34, lng: -58 }), ForbiddenError);
      await assert.rejects(addr.updateOwnAddress(db, a, "x", { label: "a" }), ForbiddenError);
      await assert.rejects(addr.deleteOwnAddress(db, a, "x"), ForbiddenError);
      await assert.rejects(setOwnPreferredPayment(db, a, "Efectivo"), ForbiddenError);
    }
  });
  it("un usuario sin ficha de cliente no tiene direcciones ni puede crearlas", async () => {
    const nadie = { kind: "cliente", userId: "u-admin" } as const;
    assert.deepEqual(await addr.listOwnAddresses(db, nadie), []);
    assert.deepEqual(await addr.createOwnAddress(db, nadie, { form: form(1), lat: -34, lng: -58 }), { ok: false, reason: "no_client" });
  });
});

describe("alta, principal y espejo en la ficha", () => {
  it("la primera es la principal y queda espejada en clients", async () => {
    const a = await made(100, { label: "  Casa " });
    assert.equal(a.isDefault, true);
    assert.equal(a.label, "Casa");
    assert.equal(a.text, "Piedras 100, Lanús");
    assert.deepEqual({ ...ficha() }, { address: "Piedras 100, Lanús", address_street: "Piedras", address_number: "100", address_floor: null, address_locality: "Lanús", address_lat: -34.6, address_lng: -58.39 });
  });
  it("la segunda no es principal y no toca el espejo; sin alias lleva el genérico", async () => {
    await made(100);
    const b = await made(200);
    assert.equal(b.isDefault, false);
    assert.equal(b.label, "Dirección");
    assert.equal(ficha().address, "Piedras 100, Lanús");
  });
  it("hacer principal a otra deja UNA sola principal y mueve el espejo", async () => {
    const a = await made(100);
    const b = await made(200);
    const moved = await addr.updateOwnAddress(db, actors.ana, b.id, { makeDefault: true });
    assert.ok(moved.ok);
    assert.deepEqual(defaults().map((r) => r.id), [b.id]);
    assert.equal(ficha().address, "Piedras 200, Lanús");
    assert.notEqual(a.id, b.id);
  });
  it("crear con makeDefault desplaza a la principal anterior", async () => {
    await made(100);
    const b = await made(200, { makeDefault: true });
    assert.equal(b.isDefault, true);
    assert.equal(defaults().length, 1);
    assert.equal(ficha().address, "Piedras 200, Lanús");
  });
  it("la base impide dos principales", () => {
    db.raw.prepare("INSERT INTO client_addresses (id, client_id, label, street, number, locality, address, lat, lng, is_default) VALUES ('a1','c-ana','x','s','1','l','s 1',-34,-58,1)").run();
    assert.throws(() => db.raw.prepare("INSERT INTO client_addresses (id, client_id, label, street, number, locality, address, lat, lng, is_default) VALUES ('a2','c-ana','x','s','2','l','s 2',-34,-58,1)").run());
  });
  it("la base rechaza coordenadas fuera de rango", () => {
    assert.throws(() => db.raw.prepare("INSERT INTO client_addresses (id, client_id, label, street, number, locality, address, lat, lng) VALUES ('a1','c-ana','x','s','1','l','s 1',91,-58)").run());
    assert.throws(() => db.raw.prepare("INSERT INTO client_addresses (id, client_id, label, street, number, locality, address, lat, lng) VALUES ('a1','c-ana','x','s','1','l','s 1',-34,181)").run());
  });
  it("editar la principal actualiza el espejo; editar otra no", async () => {
    const a = await made(100);
    const b = await made(200);
    assert.ok((await addr.updateOwnAddress(db, actors.ana, a.id, { form: form(150, { floor: "3B" }), lat: -34.5, lng: -58.5, label: "Casa" })).ok);
    assert.deepEqual({ ...ficha() }, { address: "Piedras 150, 3B, Lanús", address_street: "Piedras", address_number: "150", address_floor: "3B", address_locality: "Lanús", address_lat: -34.5, address_lng: -58.5 });
    assert.ok((await addr.updateOwnAddress(db, actors.ana, b.id, { label: "Trabajo" })).ok);
    assert.equal(ficha().address, "Piedras 150, 3B, Lanús");
  });
  it("no toca clientes de Fudo ni sin sesión", async () => {
    db.raw.prepare("UPDATE clients SET source = 'fudo', address = 'Dirección del local' WHERE id = 'c-ana'").run();
    await made(100);
    assert.equal(ficha().address, "Dirección del local");
    db.raw.prepare("INSERT INTO clients (id, name, address) VALUES ('c-sin', 'Sin sesión', 'Calle vieja 1')").run();
    assert.equal(ficha("c-sin").address, "Calle vieja 1");
    assert.equal(rows("c-sin").length, 0);
  });
});

describe("tope de 5", () => {
  it("la sexta se rechaza", async () => {
    for (let n = 1; n <= MAX_SAVED_ADDRESSES; n++) await made(n);
    assert.deepEqual(await create(99), { ok: false, reason: "limit" });
    assert.equal(rows().length, 5);
  });
  it("con altas simultáneas nunca pasa de 5 y no deja la principal a medias", async () => {
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => create(i + 1, { makeDefault: i % 2 === 0 })));
    assert.equal(results.filter((r) => r.ok).length, 5);
    assert.equal(results.filter((r) => !r.ok && r.reason === "limit").length, 7);
    assert.equal(rows().length, 5);
    assert.equal(defaults().length, 1);
  });
  it("el INSERT con 5 existentes cambia 0 filas (la guarda está en el SQL)", async () => {
    for (let n = 1; n <= 5; n++) await made(n);
    const res = await db.prepare("INSERT INTO client_addresses (id, client_id, label, street, number, locality, address, lat, lng) SELECT 'z','c-ana','x','s','1','l','s 1',-34,-58 WHERE (SELECT COUNT(*) FROM client_addresses WHERE client_id = ?) < 5").bind("c-ana").run();
    assert.equal(res.meta.changes, 0);
  });
  it("el tope es por cliente", async () => {
    for (let n = 1; n <= 5; n++) await made(n);
    assert.ok((await create(1, {}, actors.beto)).ok);
  });
});

describe("dueño (IDOR)", () => {
  it("otro cliente no ve, edita, hace principal ni borra una dirección ajena: igual que si no existiera", async () => {
    const a = await made(100);
    assert.equal(await addr.getOwnAddress(db, actors.beto, a.id), null);
    assert.deepEqual(await addr.listOwnAddresses(db, actors.beto), []);
    assert.deepEqual(await addr.updateOwnAddress(db, actors.beto, a.id, { label: "mía" }), { ok: false, reason: "not_found" });
    assert.deepEqual(await addr.updateOwnAddress(db, actors.beto, a.id, { makeDefault: true }), { ok: false, reason: "not_found" });
    assert.deepEqual(await addr.updateOwnAddress(db, actors.beto, "no-existe", { label: "x" }), { ok: false, reason: "not_found" });
    assert.equal(await addr.deleteOwnAddress(db, actors.beto, a.id), false);
    assert.equal(await addr.deleteOwnAddress(db, actors.beto, "no-existe"), false);
    await addr.markOwnAddressUsed(db, actors.beto, a.id);
    const row = rows()[0];
    assert.equal(row.label, "Dirección");
    assert.equal(row.last_used_at, null);
    assert.equal(ficha("c-beto").address, null);
  });
});

describe("duplicados", () => {
  it("la misma calle, altura, piso y localidad (sin mayúsculas, tildes ni espacios de más) no se duplica", async () => {
    const a = await made(100, { form: form(100, { street: "Pedro  Goyena", locality: "Lanús" }) });
    const r = await create(100, { form: form(100, { street: " pedro goyena ", locality: "LANUS" }) });
    assert.ok(r.ok && !r.created && r.address.id === a.id);
    assert.equal(rows().length, 1);
  });
  it("otro piso es otra dirección", async () => {
    await made(100);
    const r = await create(100, { form: form(100, { floor: "2" }) });
    assert.ok(r.ok && r.created);
  });
  it("repetir con makeDefault la hace principal en vez de duplicar", async () => {
    await made(100);
    const b = await made(200);
    const r = await create(200, { makeDefault: true });
    assert.ok(r.ok && !r.created && r.address.id === b.id && r.address.isDefault);
    assert.equal(defaults().length, 1);
  });
  it("editar una dirección para que quede igual a otra se rechaza", async () => {
    await made(100);
    const b = await made(200);
    assert.deepEqual(await addr.updateOwnAddress(db, actors.ana, b.id, { form: form(100), lat: -34, lng: -58 }), { ok: false, reason: "duplicate" });
    assert.equal(rows()[1].number, "200");
  });
});

describe("borrar", () => {
  it("borrar una común no cambia la principal", async () => {
    const a = await made(100);
    const b = await made(200);
    assert.equal(await addr.deleteOwnAddress(db, actors.ana, b.id), true);
    assert.deepEqual(defaults().map((r) => r.id), [a.id]);
    assert.equal(ficha().address, "Piedras 100, Lanús");
  });
  it("borrar un id inexistente no vacía la dirección que el local cargó en la ficha", async () => {
    db.raw.prepare("UPDATE clients SET address = 'Cargada en el local 10' WHERE id = 'c-ana'").run();
    assert.equal(await addr.deleteOwnAddress(db, actors.ana, "no-existe"), false);
    assert.equal(ficha().address, "Cargada en el local 10");
  });
  it("al borrar la principal pasa a serlo la usada más recientemente", async () => {
    const a = await made(100);
    const b = await made(200);
    const c = await made(300);
    await addr.markOwnAddressUsed(db, actors.ana, b.id);
    await new Promise((r) => setTimeout(r, 5));
    await addr.markOwnAddressUsed(db, actors.ana, c.id);
    await addr.deleteOwnAddress(db, actors.ana, a.id);
    assert.deepEqual(defaults().map((r) => r.id), [c.id]);
    assert.equal(ficha().address, "Piedras 300, Lanús");
  });
  it("si ninguna se usó, pasa a serlo la más nueva", async () => {
    const a = await made(100);
    await made(200);
    const c = await made(300);
    await addr.deleteOwnAddress(db, actors.ana, a.id);
    assert.deepEqual(defaults().map((r) => r.id), [c.id]);
  });
  it("al borrar la última se vacía la dirección de la ficha", async () => {
    const a = await made(100);
    assert.equal(await addr.deleteOwnAddress(db, actors.ana, a.id), true);
    assert.equal(rows().length, 0);
    assert.deepEqual({ ...ficha() }, { address: null, address_street: null, address_number: null, address_floor: null, address_locality: null, address_lat: null, address_lng: null });
  });
  it("los pedidos ya hechos no cambian al editar ni borrar", async () => {
    const a = await made(100);
    db.raw.prepare("UPDATE orders SET delivery_address = 'Piedras 100, Lanús' WHERE id = 'o-ana-1'").run();
    await addr.updateOwnAddress(db, actors.ana, a.id, { form: form(999), lat: -34, lng: -58 });
    await addr.deleteOwnAddress(db, actors.ana, a.id);
    assert.equal((db.raw.prepare("SELECT delivery_address AS d FROM orders WHERE id = 'o-ana-1'").get() as { d: string }).d, "Piedras 100, Lanús");
  });
  it("borrar el cliente se lleva sus direcciones (ON DELETE CASCADE)", async () => {
    await made(100);
    db.raw.prepare("DELETE FROM payment_intents WHERE client_id = 'c-ana'").run();
    db.raw.prepare("DELETE FROM clients WHERE id = 'c-ana'").run();
    assert.equal(rows().length, 0);
  });
});

describe("forma de pago preferida", () => {
  it("se guarda, se lee en el perfil y se quita", async () => {
    assert.equal(await setOwnPreferredPayment(db, actors.ana, "Mercado Pago"), true);
    assert.equal((await getOwnProfile(db, actors.ana))?.client.preferred_payment, "Mercado Pago");
    assert.equal(await setOwnPreferredPayment(db, actors.ana, null), true);
    assert.equal((await getOwnProfile(db, actors.ana))?.client.preferred_payment, null);
  });
  it("solo cambia la del propio cliente", async () => {
    await setOwnPreferredPayment(db, actors.ana, "Efectivo");
    assert.equal((await getOwnProfile(db, actors.beto))?.client.preferred_payment, null);
  });
  it("rechaza un valor inválido y la base lo impide", async () => {
    await assert.rejects(setOwnPreferredPayment(db, actors.ana, "Tarjeta" as never));
    assert.throws(() => db.raw.prepare("UPDATE clients SET preferred_payment = 'Tarjeta' WHERE id = 'c-ana'").run());
  });
});

describe("migración 0043: relleno", () => {
  const dir = new URL("../d1/migrations/", import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  const before = files.filter((f) => f < "0043");
  const sqlOf = (f: string) => readFileSync(new URL(f, dir), "utf8");

  function legacy(): DatabaseSync {
    const raw = new DatabaseSync(":memory:");
    raw.exec("PRAGMA foreign_keys = ON;");
    raw.exec([readFileSync(new URL("../d1/schema/0001_inicial.sql", import.meta.url), "utf8"), ...before.map(sqlOf)].join("\n"));
    return raw;
  }

  /** La ficha solo se rellena si tiene cuenta. */
  const conCuenta = (raw: DatabaseSync, ...ids: string[]) => {
    for (const id of ids) {
      raw.prepare(`INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, role) VALUES (?, 'X', ?, 1, '2026-01-01', '2026-01-01', 'cliente')`).run(`u-${id}`, `${id}@x.test`);
      raw.prepare("UPDATE clients SET user_id = ? WHERE id = ?").run(`u-${id}`, id);
    }
  };

  it("no copia la dirección de una ficha sin cuenta (dada de baja)", () => {
    const raw = legacy();
    raw.prepare("INSERT INTO clients (id, name, address_street, address_number, address_locality, address_lat, address_lng) VALUES ('c9','A','P','1','L',-34,-58)").run();
    raw.exec(sqlOf("0043_direcciones_cliente.sql"));
    assert.equal((raw.prepare("SELECT count(*) AS n FROM client_addresses").get() as { n: number }).n, 0);
  });

  it("copia como «Principal» la dirección con coordenadas y deja el resto como está", () => {
    const raw = legacy();
    const ins = raw.prepare("INSERT INTO clients (id, name, address, address_street, address_number, address_floor, address_between, address_locality, address_notes, address_lat, address_lng) VALUES (?,?,?,?,?,?,?,?,?,?,?)");
    ins.run("c1", "Con coord", "Piedras 100, 3B, Lanús", "Piedras", "100", "3B", "Mitre y Sáenz Peña", "Lanús", "Portón negro", -34.7, -58.39);
    ins.run("c2", "Sin coord", "Texto de Fudo 5", null, null, null, null, null, null, null, null);
    ins.run("c3", "Coord rota", "X 1", "X", "1", null, null, "L", null, 95, -58);
    conCuenta(raw, "c1", "c2", "c3");
    raw.exec(sqlOf("0043_direcciones_cliente.sql"));
    const out = raw.prepare("SELECT client_id, label, street, number, floor, between_streets, locality, notes, address, lat, lng, is_default FROM client_addresses").all();
    assert.deepEqual((out as Record<string, unknown>[]).map((r) => ({ ...r })), [{
      client_id: "c1", label: "Principal", street: "Piedras", number: "100", floor: "3B", between_streets: "Mitre y Sáenz Peña", locality: "Lanús", notes: "Portón negro",
      address: "Piedras 100, 3B, Lanús", lat: -34.7, lng: -58.39, is_default: 1,
    }]);
    assert.equal((raw.prepare("SELECT address FROM clients WHERE id = 'c2'").get() as { address: string }).address, "Texto de Fudo 5");
    assert.equal((raw.prepare("SELECT count(*) AS n FROM clients").get() as { n: number }).n, 3);
    assert.equal((raw.prepare("SELECT preferred_payment AS p FROM clients WHERE id = 'c1'").get() as { p: null }).p, null);
  });
  it("los ids del relleno son UUID: las rutas y el pedido rechazan otro formato", () => {
    const raw = legacy();
    raw.prepare("INSERT INTO clients (id, name, address_street, address_number, address_locality, address_lat, address_lng) VALUES ('c1','A','P','1','L',-34,-58)").run();
    conCuenta(raw, "c1");
    raw.exec(sqlOf("0043_direcciones_cliente.sql"));
    const ids = raw.prepare("SELECT id FROM client_addresses").all() as { id: string }[];
    assert.ok(ids.length > 0);
    for (const { id } of ids) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
  it("es idempotente en el relleno (no duplica si se corre de nuevo)", () => {
    const raw = legacy();
    raw.prepare("INSERT INTO clients (id, name, address_street, address_number, address_locality, address_lat, address_lng) VALUES ('c1','A','P','1','L',-34,-58)").run();
    conCuenta(raw, "c1");
    const sql = sqlOf("0043_direcciones_cliente.sql").replace(/ALTER TABLE[^;]*;/, "");
    raw.exec(sql);
    raw.exec(sql);
    assert.equal((raw.prepare("SELECT count(*) AS n FROM client_addresses").get() as { n: number }).n, 1);
  });
});
