import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTestDb, seed } from "./helpers/sqlite-d1.ts";

const { rest } = await import("../workers/fudo-gateway/src/db.ts");

describe("rest (D1 del Worker de Fudo)", () => {
  it("devuelve las filas cuando hay cuerpo", async () => {
    const db = createTestDb();
    seed(db);
    const rows = await rest<Array<{ id: string }>>({ DB: db }, "orders?id=eq.o-ana-1&select=id");
    assert.deepEqual(rows.map((r) => ({ ...r })), [{ id: "o-ana-1" }]);
  });

  it("tolera la respuesta vacía de Prefer: return=minimal", async () => {
    const db = createTestDb();
    seed(db);
    const out = await rest({ DB: db }, "orders?id=eq.o-ana-1", { method: "PATCH", headers: { prefer: "return=minimal" }, body: JSON.stringify({ notes: "x" }) });
    assert.equal(out, undefined);
  });

  it("falla cerrado sin el binding DB", async () => {
    await assert.rejects(() => rest({} as never, "orders?select=id"), /binding/);
  });
});

describe("listRetryable (pedidos programados)", () => {
  it("un programado se manda recién cuando falta el aviso previo; los normales siempre", async () => {
    const { listRetryable } = await import("../workers/fudo-gateway/src/db.ts");
    const db = createTestDb();
    const insert = db.raw.prepare("INSERT INTO orders (id, status, items_desc, total_cents, created_at, fudo_sync_status, scheduled_for) VALUES (?, 'Recibidos', 'x', 100, ?, 'pending', ?)");
    // El normal tiene que ser de menos de 2 h (RETRY_MAX_AGE_MS); los programados se crearon horas antes.
    insert.run("normal", "2026-10-20T14:00:00.000Z", null);
    insert.run("lejano", "2026-10-20T10:00:00.000Z", "2026-10-20T20:00:00.000Z");
    insert.run("cercano", "2026-10-20T10:00:00.000Z", "2026-10-20T15:30:00.000Z");
    db.raw.prepare("INSERT INTO global_config (key, value) VALUES ('programados_aviso_min', '45')").run();
    // Son las 14:50Z: «cercano» (15:30Z) entra en la ventana de 45 min; «lejano» (20:00Z) no.
    const ids = await listRetryable({ DB: db }, 20, Date.parse("2026-10-20T14:50:00.000Z"));
    assert.deepEqual(ids.sort(), ["cercano", "normal"]);
  });
});
