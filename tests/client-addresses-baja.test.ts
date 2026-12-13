/**
 * Baja de la cuenta de un cliente y «Mis direcciones»: se borran sus direcciones guardadas y se vacían la dirección y la forma de pago
 * de SU ficha (la ficha se conserva). Nunca se toca una ficha de Fudo, ni la de otra persona, ni la de un usuario del personal.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { deleteOwnAccount, DELETION_STEPS } from "../src/lib/data/data-deletion.ts";
import { PASSWORD, seedClientLogin, seedHistory, seedStaff, setup, type World } from "./helpers/deletion-world.ts";

async function build(): Promise<World> {
  const world = setup();
  await seedStaff(world);
  seedHistory(world);
  await seedClientLogin(world);
  const run = (sql: string, ...p: (string | number | null)[]) => world.db.raw.prepare(sql).run(...p);
  const addr = "INSERT INTO client_addresses (id, client_id, label, street, number, locality, address, lat, lng, is_default) VALUES (?, ?, 'x', 's', '1', 'l', 's 1, l', -34, -58, ?)";
  run(addr, "ad-cli-1", "c-cli", 1);
  run(addr, "ad-cli-2", "c-cli", 0);
  run(addr, "ad-ger", "c-ger", 1);
  run(addr, "ad-otro", "c-otro", 1);
  run("UPDATE clients SET address_street = 's', address_number = '1', address_locality = 'l', address_lat = -34, address_lng = -58, preferred_payment = 'Efectivo' WHERE id IN ('c-cli', 'c-ger', 'c-otro')");
  run(`INSERT INTO clients (id, name, source, address, preferred_payment, user_id) VALUES ('c-fudo', 'Cliente Fudo', 'fudo', 'Dirección de Fudo 1', 'Efectivo', NULL)`);
  return world;
}

const fichaOf = (w: World, id: string) => w.db.raw.prepare("SELECT address, address_street, address_lat, address_lng, preferred_payment FROM clients WHERE id = ?").get(id) as Record<string, unknown>;
const addressCount = (w: World, id: string) => (w.db.raw.prepare("SELECT count(*) AS n FROM client_addresses WHERE client_id = ?").get(id) as { n: number }).n;

describe("baja de un cliente con direcciones guardadas", () => {
  it("borra sus direcciones y vacía la dirección y la preferencia de su ficha; la ficha queda", async () => {
    const w = await build();
    const r = await deleteOwnAccount(w.db, w.auth, { userId: "u-cli", password: PASSWORD }, w.opts);
    assert.ok(r.ok, r.ok ? "" : r.error);
    if (r.ok) assert.deepEqual({ d: r.value.counts.direcciones, f: r.value.counts.ficha }, { d: 2, f: 1 });
    assert.equal(addressCount(w, "c-cli"), 0);
    assert.deepEqual({ ...fichaOf(w, "c-cli") }, { address: null, address_street: null, address_lat: null, address_lng: null, preferred_payment: null });
    assert.equal((w.db.raw.prepare("SELECT count(*) AS n FROM clients WHERE id = 'c-cli'").get() as { n: number }).n, 1);
  });
  it("no toca la ficha de Fudo, ni la de otro cliente, ni la de un usuario del personal que compró", async () => {
    const w = await build();
    await deleteOwnAccount(w.db, w.auth, { userId: "u-cli", password: PASSWORD }, w.opts);
    assert.equal(fichaOf(w, "c-fudo").address, "Dirección de Fudo 1");
    assert.equal(fichaOf(w, "c-fudo").preferred_payment, "Efectivo");
    for (const id of ["c-ger", "c-otro"]) {
      assert.equal(fichaOf(w, id).address_street, "s", id);
      assert.equal(fichaOf(w, id).preferred_payment, "Efectivo", id);
      assert.equal(addressCount(w, id), 1, id);
    }
  });
  it("en una ficha de Fudo atada a la cuenta se borran las direcciones que cargó el cliente, pero la ficha no se toca", async () => {
    const w = await build();
    w.db.raw.prepare("UPDATE clients SET source = 'fudo' WHERE id = 'c-cli'").run();
    await deleteOwnAccount(w.db, w.auth, { userId: "u-cli", password: PASSWORD }, w.opts);
    assert.equal(addressCount(w, "c-cli"), 0);
    assert.equal(fichaOf(w, "c-cli").address_street, "s");
  });
  it("los dos pasos nuevos van antes de borrar la cuenta (después el trigger desvincula la ficha)", () => {
    const keys = DELETION_STEPS.map((s) => s.key);
    assert.ok(keys.indexOf("direcciones") < keys.indexOf("user") && keys.indexOf("ficha") < keys.indexOf("user"));
  });
});
