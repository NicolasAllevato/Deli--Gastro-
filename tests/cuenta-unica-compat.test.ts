/** Cuenta única: lo existente sigue andando sin la migración 0046; cambiar el teléfono borra la verificación; la baja de la cuenta limpia el vínculo. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createTestDb } from "./helpers/sqlite-d1.ts";

const link = await import("../src/lib/data/client-link.ts");
const { updateClient } = await import("../src/lib/data/clients.ts");
const { findVerifiedClientId } = await import("../src/lib/whatsapp/inbound.ts");
const { createFakeClient } = await import("../src/lib/demo/fake-client.ts");
const { executeD1Plan } = await import("../src/lib/data/plan-sql.ts");
const { actors } = await import("./helpers/sqlite-d1.ts");

type Plan = Parameters<typeof executeD1Plan>[2];
const ana = { kind: "cliente", userId: "u-ana" } as const;
const admin = { kind: "admin", userId: "u-admin" } as const;

function seeded() {
  const db = createTestDb();
  db.raw.exec(`INSERT INTO "user" (id, email, role, createdAt, updatedAt) VALUES ('u-ana', 'ana@x.test', 'cliente', 'x', 'x'), ('u-admin', 'ad@x.test', 'admin', 'x', 'x')`);
  db.raw.exec(`INSERT INTO clients (id, user_id, name, phone, phone_digits, phone_verified_at) VALUES ('acc', 'u-ana', 'Ana', '+5491155551234', '1155551234', '2026-12-01T00:00:00.000Z')`);
  return db;
}

/** La base como estaba antes de la 0046. */
function withoutMigration() {
  const db = seeded();
  db.raw.exec(`DROP TRIGGER user_before_delete_keep_client; DROP TRIGGER clients_assign_number; DROP TRIGGER clients_assign_number_on_real;
    DROP INDEX clients_phone_verified_uidx; DROP INDEX clients_client_number_uidx;
    ALTER TABLE clients DROP COLUMN phone_verified_at; ALTER TABLE clients DROP COLUMN client_number; ALTER TABLE clients DROP COLUMN account_closed_at;
    DROP TABLE client_link_codes; DROP TABLE client_link_attempts; DROP TABLE client_number_counter;
    CREATE TRIGGER user_before_delete_keep_client BEFORE DELETE ON "user" BEGIN UPDATE clients SET user_id = NULL WHERE user_id = OLD.id; END;`);
  return db;
}

describe("sin la migración 0046", () => {
  it("el estado se lee (sin número ni vínculo), no se puede pedir código y el resto de la ficha se edita igual", async () => {
    const db = withoutMigration();
    assert.deepEqual(await link.linkStatus(db, ana), { available: false, clientNumber: null, linked: false, phone: null, pending: null });
    assert.deepEqual(await link.createLinkCode(db, ana, { secret: "s" }), { ok: false, reason: "unavailable" });
    assert.equal(await updateClient(db, ana, "acc", { name: "Ana B" }), true);
    assert.equal(await updateClient(db, ana, "acc", { phone: "11 4444-9999" }), true);
    assert.equal((db.raw.prepare("SELECT phone_digits AS p FROM clients WHERE id = 'acc'").get() as { p: string }).p, "1144449999");
  });

  it("buscar la cuenta verificada por teléfono no rompe: devuelve null", async () => {
    const db = withoutMigration();
    const fake = createFakeClient({ execute: async (plan) => executeD1Plan(db, actors.system, plan as unknown as Plan), getUser: async () => null, signIn: async () => ({ error: { message: "no" } }), signOut: async () => {} });
    assert.equal(await findVerifiedClientId(fake, "5491155551234"), null);
  });
});

describe("con la migración 0046", () => {
  it("cambiar el teléfono (perfil o admin) borra la verificación; el mismo teléfono con otro formato no", async () => {
    const db = seeded();
    assert.equal(await updateClient(db, admin, "acc", { phone: "+54 9 11 5555-1234" }), true);
    assert.notEqual((db.raw.prepare("SELECT phone_verified_at AS v FROM clients WHERE id = 'acc'").get() as { v: string | null }).v, null);
    assert.equal(await updateClient(db, admin, "acc", { name: "Ana C" }), true);
    assert.notEqual((db.raw.prepare("SELECT phone_verified_at AS v FROM clients WHERE id = 'acc'").get() as { v: string | null }).v, null);
    assert.equal(await updateClient(db, ana, "acc", { phone: "11 4444-9999" }), true);
    assert.equal((db.raw.prepare("SELECT phone_verified_at AS v FROM clients WHERE id = 'acc'").get() as { v: string | null }).v, null);
  });

  it("la cuenta verificada se encuentra por teléfono y deja de encontrarse al cambiarlo", async () => {
    const db = seeded();
    const fake = createFakeClient({ execute: async (plan) => executeD1Plan(db, actors.system, plan as unknown as Plan), getUser: async () => null, signIn: async () => ({ error: { message: "no" } }), signOut: async () => {} });
    assert.equal(await findVerifiedClientId(fake, "+54 9 11 5555-1234"), "acc");
    await updateClient(db, admin, "acc", { phone: "11 4444-9999" });
    assert.equal(await findVerifiedClientId(fake, "5491155551234"), null);
  });

  it("dar de baja la cuenta limpia la verificación, anula los códigos pendientes y conserva el número de cliente", async () => {
    const db = seeded();
    const before = (db.raw.prepare("SELECT client_number AS n FROM clients WHERE id = 'acc'").get() as { n: number }).n;
    db.raw.exec(`INSERT INTO client_link_codes (id, client_id, code_hash, expires_at) VALUES ('k1', 'acc', 'h1', '2099-01-01T00:00:00.000Z')`);
    db.raw.exec(`DELETE FROM "user" WHERE id = 'u-ana'`);
    assert.deepEqual({ ...(db.raw.prepare("SELECT user_id, phone_verified_at, client_number FROM clients WHERE id = 'acc'").get() as object) }, { user_id: null, phone_verified_at: null, client_number: before });
    assert.deepEqual({ ...(db.raw.prepare("SELECT outcome FROM client_link_codes WHERE id = 'k1'").get() as object) }, { outcome: "rejected" });
    // El teléfono quedó libre para otra cuenta.
    db.raw.exec(`INSERT INTO "user" (id, email, role, createdAt, updatedAt) VALUES ('u-otra', 'o@x.test', 'cliente', 'x', 'x')`);
    db.raw.exec(`INSERT INTO clients (id, user_id, name, phone_digits, phone_verified_at) VALUES ('c2', 'u-otra', 'Otra', '1155551234', '2026-12-02T00:00:00.000Z')`);
  });
});
