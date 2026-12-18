import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { applyImportPlan } from "../src/lib/catalog/apply.ts";
import type { ImportPlan } from "../src/lib/catalog/sheet.ts";

const PLAN: ImportPlan = {
  creates: [],
  fudoIgnored: [],
  newCategories: [],
  unchanged: 0,
  errors: [],
  updates: [
    { line: 2, id: "fudo", name: "Napolitana", changes: ["nombre", "descripción", "categoría"], patch: { name: "Otro", description: "Con ajo", categoryName: "Postres" } },
    { line: 3, id: "libre", name: "Muzzarella", changes: ["nombre", "precio"], patch: { name: "Muzza", price: 9500 } },
  ],
};

function fakeDb() {
  const writes: Array<{ id: string; patch: Record<string, unknown> }> = [];
  const db = {
    from: () => ({
      select: () => ({ in: async () => ({ data: [{ id: "fudo", fudo_id: 77 }, { id: "libre", fudo_id: null }], error: null }) }),
      update: (patch: Record<string, unknown>) => ({
        eq: async (_col: string, id: string) => {
          writes.push({ id, patch });
          return { error: null };
        },
      }),
    }),
  };
  return { db: db as never, writes };
}

describe("applyImportPlan: segunda barrera de Fudo", () => {
  it("no escribe nombre ni categoría de un producto de Fudo aunque el plan los traiga", async () => {
    const { db, writes } = fakeDb();
    const categories = [{ id: "c-postres", name: "Postres", description: "", is_active: true, points_per_100: null }];
    await applyImportPlan(db, PLAN, categories);
    assert.deepEqual(writes.find((w) => w.id === "fudo")?.patch, { description: "Con ajo" });
    assert.deepEqual(writes.find((w) => w.id === "libre")?.patch, { name: "Muzza", price: 9500 });
  });
});
