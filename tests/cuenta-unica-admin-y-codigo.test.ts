/** Lista de clientes del admin con N.º de cliente (búsqueda por número, compatible sin la 0046) y piezas puras del código de vinculación. */
import { beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { createTestDb, actors } from "./helpers/sqlite-d1.ts";
import { executeD1Plan, type Plan } from "../src/lib/data/plan-sql.ts";

const { createFakeClient } = await import("../src/lib/demo/fake-client.ts");
const { listAdminClients, clientNumberQuery } = await import("../src/lib/clients/admin-list.ts");
const code = await import("../src/lib/clients/link-code.ts");

let sqlite: ReturnType<typeof createTestDb>;
let db: ReturnType<typeof createFakeClient>;

function fake(base: ReturnType<typeof createTestDb>) {
  return createFakeClient({
    execute: async (plan) => executeD1Plan(base, actors.system, plan as unknown as Plan),
    getUser: async () => null,
    signIn: async () => ({ error: { message: "no" } }),
    signOut: async () => {},
  });
}

beforeEach(() => {
  sqlite = createTestDb();
  sqlite.raw.exec(`INSERT INTO clients (id, name, phone, phone_digits, created_at) VALUES ('a', 'Ana Gómez', '+5491155550001', '1155550001', '2026-01-01T00:00:00Z')`);
  sqlite.raw.exec(`INSERT INTO clients (id, name, phone, phone_digits, created_at, phone_verified_at) VALUES ('b', 'Beto Ruiz', '+5491155550002', '1155550002', '2026-01-02T00:00:00Z', '2026-12-01T00:00:00Z')`);
  sqlite.raw.exec(`INSERT INTO clients (id, name, is_anonymous, created_at) VALUES ('z', 'Mostrador', 1, '2026-01-03T00:00:00Z')`);
  db = fake(sqlite);
});

describe("admin: número de cliente", () => {
  it("la lista trae el N.º y si el WhatsApp está vinculado; las anónimas no entran", async () => {
    const page = await listAdminClients(db, { sort: "recientes" });
    assert.deepEqual(page.clients.map((c) => [c.name, c.clientNumber, c.phoneVerified]), [["Beto Ruiz", 2, true], ["Ana Gómez", 1, false]]);
  });

  it("se busca por número en cualquier forma (2, 000002, #2, N.º 2) y también por nombre", async () => {
    for (const q of ["2", "000002", "#2", "N.º 2", "n° 000002"]) {
      const page = await listAdminClients(db, { q });
      assert.deepEqual(page.clients.map((c) => c.name), ["Beto Ruiz"], q);
    }
    assert.deepEqual((await listAdminClients(db, { q: "ana" })).clients.map((c) => c.name), ["Ana Gómez"]);
    assert.equal((await listAdminClients(db, { q: "9" })).clients.length, 0);
  });

  it("clientNumberQuery solo reconoce números cortos", () => {
    assert.equal(clientNumberQuery("000123"), 123);
    assert.equal(clientNumberQuery("12345678"), null);
    assert.equal(clientNumberQuery("Beto"), null);
  });

  it("sin la migración 0046 la lista sigue andando, sin números", async () => {
    const old = createTestDb();
    old.raw.exec(`DROP TRIGGER user_before_delete_keep_client; DROP TRIGGER clients_assign_number; DROP TRIGGER clients_assign_number_on_real;
      DROP INDEX clients_phone_verified_uidx; DROP INDEX clients_client_number_uidx;
      ALTER TABLE clients DROP COLUMN phone_verified_at; ALTER TABLE clients DROP COLUMN client_number;
      CREATE TRIGGER user_before_delete_keep_client BEFORE DELETE ON "user" BEGIN UPDATE clients SET user_id = NULL WHERE user_id = OLD.id; END;`);
    old.raw.exec(`INSERT INTO clients (id, name, created_at) VALUES ('a', 'Ana', '2026-01-01T00:00:00Z')`);
    const page = await listAdminClients(fake(old), { q: "ana" });
    assert.deepEqual(page.clients.map((c) => [c.name, c.clientNumber, c.phoneVerified]), [["Ana", null, false]]);
  });
});

describe("código de vinculación (piezas puras)", () => {
  it("8 caracteres sin ambiguos y distintos entre sí", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const c = code.generateLinkCode();
      assert.match(c, /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/);
      assert.ok(!/[01ILO]/.test(c));
      seen.add(c);
    }
    assert.equal(seen.size, 200);
  });

  it("el mensaje se lee de punta a punta o no se lee", () => {
    const c = "ABCD2345";
    assert.equal(code.parseLinkMessage(code.linkMessageText(c)), c);
    assert.equal(code.parseLinkMessage("vincular mi cuenta:abcd2345"), c);
    assert.equal(code.parseLinkMessage("Vincular mi cuenta: ABCD 2345"), c);
    assert.equal(code.parseLinkMessage("hola Vincular mi cuenta: ABCD2345"), null);
    assert.equal(code.parseLinkMessage("Vincular mi cuenta: ABCD2345 gracias"), null);
    assert.equal(code.parseLinkMessage("Vincular mi cuenta: ABCD1345"), null);
    assert.equal(code.parseLinkMessage("Vincular mi cuenta:"), null);
  });

  it("VINCULAR y NO enteros, nada más; el SÍ suelto solo recuerda", () => {
    for (const t of ["Vincular", "VINCULAR!", "vincular."]) assert.deepEqual(code.parseLinkIntent(t), { kind: "answer", answer: "yes" }, t);
    for (const t of ["No", "no.", "NO!"]) assert.deepEqual(code.parseLinkIntent(t), { kind: "answer", answer: "no" }, t);
    for (const t of ["Sí", "si", "SI!", "sí."]) assert.deepEqual(code.parseLinkIntent(t), { kind: "answer", answer: "soft" }, t);
    for (const t of ["si quiero", "no gracias", "dale", "ok", "", "sipi"]) assert.equal(code.parseLinkIntent(t), null, t);
  });

  it("el hash depende del secreto y del código, no guarda el código", async () => {
    const a = await code.hashLinkCode("ABCD2345", "s1");
    assert.equal(a, await code.hashLinkCode("abcd2345", "s1"));
    assert.notEqual(a, await code.hashLinkCode("ABCD2345", "s2"));
    assert.ok(!a.includes("ABCD2345"));
    assert.equal(a.length, 64);
  });

  it("nombre y email enmascarados; número de cliente con ceros", () => {
    assert.equal(code.shortName("Juan Pérez Gómez"), "Juan P.");
    assert.equal(code.shortName("Juan"), "Juan");
    assert.equal(code.shortName(""), "tu cuenta");
    assert.equal(code.maskAccountEmail("juan@correo.com"), "j•••@correo.com");
    assert.equal(code.maskLinkedPhone("+54 9 11 5555-1234"), "•••• 1234");
    assert.equal(code.formatClientNumber(123), "000123");
    assert.equal(code.formatClientNumber(null), null);
  });
});
