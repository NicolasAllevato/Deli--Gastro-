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
