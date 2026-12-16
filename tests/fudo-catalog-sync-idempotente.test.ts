/** El sync del catálogo solo escribe en D1 lo que cambió (mapeo de productos y modificadores). */
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createTestDb, seed } from "./helpers/sqlite-d1.ts";
import { planCatalogSync, type ModifierSyncPlan, type ExistingProduct } from "../workers/fudo-gateway/src/catalog.ts";
import { applyModifiers, applyPlan, catalogRunLoggedRecently } from "../workers/fudo-gateway/src/catalog-sync.ts";

let db: ReturnType<typeof createTestDb>;
let writes: string[];

/** Misma base, pero anotando cada sentencia que escribe (INSERT/UPDATE/DELETE). */
function env() {
  const spy = {
    prepare: (sql: string) => {
      if (/^\s*(INSERT|UPDATE|DELETE)/i.test(sql)) writes.push(sql.replace(/\s+/g, " ").trim());
      return db.prepare(sql);
    },
    batch: db.batch,
  };
  return { DB: spy as unknown as typeof db };
}
const writesTo = (table: string) => writes.filter((w) => new RegExp(`(INTO|UPDATE|FROM) "?${table}"? `, "i").test(w));

beforeEach(() => {
  db = createTestDb();
  seed(db);
  writes = [];
});

async function existing(): Promise<ExistingProduct[]> {
  const rows = db.raw.prepare("SELECT id, name, fudo_id, price_cents, is_active, category_id FROM products").all() as Array<{
    id: string; name: string; fudo_id: number | null; price_cents: number; is_active: number; category_id: string | null;
  }>;
  return rows.map((r) => ({ id: r.id, name: r.name, fudo_id: r.fudo_id, price: r.price_cents / 100, is_active: r.is_active === 1, category_id: r.category_id }));
}

async function runSync(fudoProducts: Array<{ id: number; name: string; price: number }>): Promise<void> {
  const products = await existing();
  const categories = db.raw.prepare("SELECT id, name, fudo_id FROM categories").all() as Array<{ id: string; name: string; fudo_id: number | null }>;
  const plan = planCatalogSync({
    fudoCategories: [],
    fudoProducts: fudoProducts.map((p) => ({ ...p, active: true, categoryId: null, sellAlone: true })),
    categories: categories.map((c) => ({ ...c })),
    products,
  });
  await applyPlan(env(), plan, products);
}

describe("fudo_product_map", () => {
  it("la primera corrida lo llena y la segunda, sin cambios, no escribe", async () => {
    await runSync([{ id: 501, name: "Pizza Fudo", price: 9000 }]);
    assert.ok(writesTo("fudo_product_map").length > 0);
    assert.equal((db.raw.prepare("SELECT count(*) AS n FROM fudo_product_map WHERE fudo_product_id = 501").get() as { n: number }).n, 1);
    writes = [];
    await runSync([{ id: 501, name: "Pizza Fudo", price: 9000 }]);
    assert.deepEqual(writes, []);
  });

  it("si cambia el nombre en Fudo, actualiza solo esa fila", async () => {
    await runSync([{ id: 501, name: "Pizza Fudo", price: 9000 }]);
    writes = [];
    await runSync([{ id: 501, name: "Pizza Fudo Grande", price: 9000 }]);
    assert.equal(writesTo("fudo_product_map").length, 1);
    assert.equal((db.raw.prepare("SELECT fudo_name FROM fudo_product_map WHERE fudo_product_id = 501").get() as { fudo_name: string }).fudo_name, "Pizza Fudo Grande");
  });
});

describe("modificadores", () => {
  const plan = (): ModifierSyncPlan => ({
    groups: [{ fudo_id: 1, name: "Relleno", min_qty: 1, max_qty: 1, required: 1, kind: null }],
    options: [
      { fudo_id: 10, group_fudo_id: 1, product_fudo_id: 200, name: "Carne", price_cents: 0, position: 0, is_active: 1 },
      { fudo_id: 11, group_fudo_id: 1, product_fudo_id: 201, name: "Jamón", price_cents: 0, position: 1, is_active: 1 },
    ],
    productGroups: [{ product_fudo_id: 212, group_fudo_id: 1 }],
  });
  const count = (table: string) => (db.raw.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

  it("la primera corrida escribe todo; la segunda, igual, no escribe nada", async () => {
    await applyModifiers(env(), plan());
    assert.deepEqual([count("fudo_modifier_groups"), count("fudo_modifier_options"), count("fudo_product_groups")], [1, 2, 1]);
    writes = [];
    await applyModifiers(env(), plan());
    assert.deepEqual(writes, []);
  });

  it("un precio distinto reescribe solo las opciones", async () => {
    await applyModifiers(env(), plan());
    writes = [];
    const changed = plan();
    changed.options[0] = { ...changed.options[0]!, price_cents: 500 };
    await applyModifiers(env(), changed);
    assert.equal(writes.length, 1);
    assert.match(writes[0]!, /fudo_modifier_options/);
    assert.equal((db.raw.prepare("SELECT price_cents FROM fudo_modifier_options WHERE fudo_id = 10").get() as { price_cents: number }).price_cents, 500);
  });

  it("lo que Fudo ya no lista se borra y los vínculos se ajustan", async () => {
    await applyModifiers(env(), plan());
    const next: ModifierSyncPlan = {
      groups: plan().groups,
      options: [plan().options[0]!],
      productGroups: [{ product_fudo_id: 213, group_fudo_id: 1 }],
    };
    await applyModifiers(env(), next);
    assert.deepEqual(db.raw.prepare("SELECT fudo_id FROM fudo_modifier_options").all().map((r) => (r as { fudo_id: number }).fudo_id), [10]);
    assert.deepEqual(db.raw.prepare("SELECT product_fudo_id FROM fudo_product_groups").all().map((r) => (r as { product_fudo_id: number }).product_fudo_id), [213]);
  });

  it("un grupo que desaparece se borra, con sus opciones y vínculos", async () => {
    const two: ModifierSyncPlan = {
      groups: [...plan().groups, { fudo_id: 2, name: "Salsa", min_qty: 0, max_qty: 1, required: 0, kind: null }],
      options: [...plan().options, { fudo_id: 20, group_fudo_id: 2, product_fudo_id: 300, name: "Barbacoa", price_cents: 0, position: 0, is_active: 1 }],
      productGroups: [...plan().productGroups, { product_fudo_id: 214, group_fudo_id: 2 }],
    };
    await applyModifiers(env(), two);
    assert.deepEqual([count("fudo_modifier_groups"), count("fudo_modifier_options"), count("fudo_product_groups")], [2, 3, 2]);
    await applyModifiers(env(), plan());
    assert.deepEqual([count("fudo_modifier_groups"), count("fudo_modifier_options"), count("fudo_product_groups")], [1, 2, 1]);
  });

  it("un plan con grupos pero sin opciones no borra opciones", async () => {
    await applyModifiers(env(), plan());
    await applyModifiers(env(), { ...plan(), options: [] });
    assert.equal(count("fudo_modifier_options"), 2);
  });

  it("un plan con grupos pero sin vínculos no borra vínculos", async () => {
    await applyModifiers(env(), plan());
    await applyModifiers(env(), { ...plan(), productGroups: [] });
    assert.equal(count("fudo_product_groups"), 1);
  });

  it("una respuesta sin grupos no borra nada", async () => {
    await applyModifiers(env(), plan());
    writes = [];
    await applyModifiers(env(), { groups: [], options: [], productGroups: [] });
    assert.deepEqual(writes, []);
    assert.equal(count("fudo_modifier_groups"), 1);
  });
});

describe("registro diario de corridas sin cambios", () => {
  const insertRun = (id: string, kind: string, hoursAgo: number) =>
    db.raw.prepare("INSERT INTO fudo_sync_runs (id, ran_at, ok, kind) VALUES (?, ?, 1, ?)").run(id, new Date(Date.now() - hoursAgo * 3_600_000).toISOString(), kind);

  it("sin filas de catálogo en 24 h pide registrar la corrida", async () => {
    assert.equal(await catalogRunLoggedRecently(env()), false);
    insertRun("viejo", "catalog", 30);
    insertRun("ventas", "sales", 1);
    assert.equal(await catalogRunLoggedRecently(env()), false);
  });

  it("con una fila de catálogo reciente no vuelve a registrar", async () => {
    insertRun("reciente", "catalog", 3);
    assert.equal(await catalogRunLoggedRecently(env()), true);
  });
});
