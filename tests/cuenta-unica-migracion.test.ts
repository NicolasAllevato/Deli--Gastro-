/** Migración 0046 (cuenta única): número de cliente (backfill, trigger, sin reciclaje), teléfono verificado único y tablas de códigos. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";

const SCHEMA = readFileSync(new URL("../d1/schema/0001_inicial.sql", import.meta.url), "utf8");
const DIR = new URL("../d1/migrations/", import.meta.url);
const MIGRATION = "0046_cuenta_unica.sql";

function dbBefore() {
  const raw = new DatabaseSync(":memory:");
  raw.exec("PRAGMA foreign_keys = ON;");
  raw.exec(SCHEMA);
  for (const f of readdirSync(DIR).filter((n) => n.endsWith(".sql") && n < MIGRATION).sort()) raw.exec(readFileSync(new URL(f, DIR), "utf8"));
  return raw;
}
const migrate = (raw: DatabaseSync) => raw.exec(readFileSync(new URL(MIGRATION, DIR), "utf8"));
const numberOf = (raw: DatabaseSync, id: string) => (raw.prepare("SELECT client_number AS n FROM clients WHERE id = ?").get(id) as { n: number | null }).n;
const add = (raw: DatabaseSync, id: string, createdAt: string, anon = 0) =>
  raw.prepare("INSERT INTO clients (id, name, created_at, is_anonymous) VALUES (?, ?, ?, ?)").run(id, `N ${id}`, createdAt, anon);

describe("migración 0046: número de cliente", () => {
  it("es la única con ese número", () => {
    assert.equal(readdirSync(DIR).filter((n) => n.startsWith("0046_")).length, 1);
  });

  it("backfill por orden de alta (created_at, id) y sin número para las anónimas", () => {
    const raw = dbBefore();
    add(raw, "b", "2026-01-02T00:00:00Z");
    add(raw, "a", "2026-01-01T00:00:00Z");
    add(raw, "anon", "2026-01-01T00:00:00Z", 1);
    add(raw, "c", "2026-01-02T00:00:00Z");
    migrate(raw);
    assert.deepEqual([numberOf(raw, "a"), numberOf(raw, "b"), numberOf(raw, "c"), numberOf(raw, "anon")], [1, 2, 3, null]);
    assert.equal((raw.prepare("SELECT last_number AS n FROM client_number_counter").get() as { n: number }).n, 3);
  });

  it("las nuevas siguen la numeración (una por una, multi-fila y con upsert) sin repetirse", () => {
    const raw = dbBefore();
    add(raw, "a", "2026-01-01T00:00:00Z");
    migrate(raw);
    raw.prepare("INSERT INTO clients (id, name) VALUES ('x', 'X')").run();
    raw.exec("INSERT INTO clients (id, name) VALUES ('y', 'Y'), ('z', 'Z')");
    raw.prepare("INSERT INTO clients (id, name, fudo_customer_id) VALUES ('f', 'F', 7) ON CONFLICT (fudo_customer_id) DO UPDATE SET name = excluded.name").run();
    raw.prepare("INSERT INTO clients (id, name, fudo_customer_id) VALUES ('f2', 'F2', 7) ON CONFLICT (fudo_customer_id) DO UPDATE SET name = excluded.name").run();
    assert.deepEqual(["a", "x", "y", "z", "f"].map((id) => numberOf(raw, id)), [1, 2, 3, 4, 5]);
    // El upsert que actualiza no consume número.
    raw.prepare("INSERT INTO clients (id, name) VALUES ('w', 'W')").run();
    assert.equal(numberOf(raw, "w"), 6);
    const dup = raw.prepare("SELECT client_number, count(*) AS n FROM clients GROUP BY client_number HAVING n > 1").all();
    assert.equal(dup.length, 0);
  });

  it("nunca se reutiliza: borrar la ficha con el número mayor no lo libera", () => {
    const raw = dbBefore();
    add(raw, "a", "2026-01-01T00:00:00Z");
    add(raw, "b", "2026-01-02T00:00:00Z");
    migrate(raw);
    raw.prepare("DELETE FROM clients WHERE id = 'b'").run();
    raw.prepare("INSERT INTO clients (id, name) VALUES ('c', 'C')").run();
    assert.equal(numberOf(raw, "c"), 3);
  });

  it("una anónima que pasa a real recibe número; el número no cambia al editar la ficha", () => {
    const raw = dbBefore();
    migrate(raw);
    add(raw, "anon", "2026-01-01T00:00:00Z", 1);
    assert.equal(numberOf(raw, "anon"), null);
    raw.prepare("UPDATE clients SET is_anonymous = 0 WHERE id = 'anon'").run();
    assert.equal(numberOf(raw, "anon"), 1);
    raw.prepare("UPDATE clients SET name = 'Otro', is_anonymous = 0 WHERE id = 'anon'").run();
    assert.equal(numberOf(raw, "anon"), 1);
  });

  it("dos escrituras en transacciones seguidas no repiten número", () => {
    const raw = dbBefore();
    migrate(raw);
    for (let i = 0; i < 25; i++) raw.prepare("INSERT INTO clients (id, name) VALUES (?, 'N')").run(`k${i}`);
    const numbers = (raw.prepare("SELECT client_number AS n FROM clients ORDER BY client_number").all() as Array<{ n: number }>).map((r) => r.n);
    assert.deepEqual(numbers, Array.from({ length: 25 }, (_, i) => i + 1));
  });
});

describe("migración 0046: teléfono verificado y códigos", () => {
  it("un teléfono verificado pertenece a una sola ficha, pero puede haber varias sin verificar", () => {
    const raw = dbBefore();
    migrate(raw);
    const ins = raw.prepare("INSERT INTO clients (id, name, phone_digits, phone_verified_at) VALUES (?, 'N', ?, ?)");
    ins.run("a", "1155551234", null);
    ins.run("b", "1155551234", null);
    ins.run("c", "1155551234", "2026-12-01T00:00:00Z");
    assert.throws(() => ins.run("d", "1155551234", "2026-12-02T00:00:00Z"), /UNIQUE/);
  });

  it("dar de baja la cuenta desvincula la ficha y limpia la verificación", () => {
    const raw = dbBefore();
    migrate(raw);
    raw.exec(`INSERT INTO "user" (id, email, role, createdAt, updatedAt) VALUES ('u1', 'a@x.test', 'cliente', 'x', 'x')`);
    raw.exec("INSERT INTO clients (id, user_id, name, phone_digits, phone_verified_at) VALUES ('c1', 'u1', 'Ana', '1155551234', '2026-12-01T00:00:00Z')");
    raw.exec(`DELETE FROM "user" WHERE id = 'u1'`);
    const row = raw.prepare("SELECT user_id, phone_verified_at, client_number FROM clients WHERE id = 'c1'").get() as Record<string, unknown>;
    assert.equal(row.user_id, null);
    assert.equal(row.phone_verified_at, null);
    assert.equal(row.client_number, 1);
  });

  it("client_link_codes: el hash es único y borrar la ficha borra sus códigos", () => {
    const raw = dbBefore();
    migrate(raw);
    raw.exec("INSERT INTO clients (id, name) VALUES ('c1', 'Ana')");
    const ins = raw.prepare("INSERT INTO client_link_codes (id, client_id, code_hash, expires_at) VALUES (?, 'c1', ?, '2099-01-01T00:00:00Z')");
    ins.run("k1", "h1");
    assert.throws(() => ins.run("k2", "h1"), /UNIQUE/);
    raw.exec("DELETE FROM clients WHERE id = 'c1'");
    assert.equal((raw.prepare("SELECT count(*) AS n FROM client_link_codes").get() as { n: number }).n, 0);
  });
});
