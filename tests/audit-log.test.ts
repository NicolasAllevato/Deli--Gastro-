import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTestDb } from "./helpers/sqlite-d1.ts";
import { recordAudit } from "../src/lib/data/audit-log.ts";

const admin = { kind: "admin", userId: "u1" } as const;

describe("recordAudit", () => {
  it("guarda quién, qué y el detalle", async () => {
    const db = createTestDb();
    const ok = await recordAudit(db, admin, { actorId: "u1", actorEmail: "a@b.com", action: "clients.export", detail: { rows: 5, format: "csv" } });
    assert.equal(ok, true);
    const row = db.raw.prepare("SELECT * FROM audit_log").get() as Record<string, string>;
    assert.equal(row.actor_email, "a@b.com");
    assert.equal(row.action, "clients.export");
    assert.deepEqual(JSON.parse(row.detail), { rows: 5, format: "csv" });
    assert.ok(row.created_at);
  });

  it("un detalle demasiado grande se guarda como truncado y sigue siendo JSON válido", async () => {
    const db = createTestDb();
    await recordAudit(db, admin, { actorId: "u1", actorEmail: null, action: "x", detail: { texto: "a".repeat(2000) } });
    const row = db.raw.prepare("SELECT detail FROM audit_log").get() as { detail: string };
    assert.deepEqual(JSON.parse(row.detail), { truncado: true });
  });

  it("un fallo de la base no tira: devuelve false", async () => {
    const db = createTestDb();
    db.raw.exec("DROP TABLE audit_log");
    const orig = console.error;
    console.error = () => {};
    try {
      assert.equal(await recordAudit(db, admin, { actorId: "u1", actorEmail: null, action: "x" }), false);
    } finally {
      console.error = orig;
    }
  });

  it("un actor sin permisos no registra", async () => {
    const db = createTestDb();
    const orig = console.error;
    console.error = () => {};
    try {
      assert.equal(await recordAudit(db, { kind: "anon" }, { actorId: null, actorEmail: null, action: "x" }), false);
    } finally {
      console.error = orig;
    }
    assert.equal((db.raw.prepare("SELECT count(*) c FROM audit_log").get() as { c: number }).c, 0);
  });
});
