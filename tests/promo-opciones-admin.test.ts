/** Guardado de «Qué elige el cliente»: validación contra Fudo, ids estables, advertencias. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createDemoDb, setConfig, type DemoDb } from "./helpers/demo-db.ts";

const { loadAdminPromoOptions, savePromoOptions, promoOptionsInputSchema, PromoOptionsError } = await import("../src/lib/promo-options-admin.ts");

const now = "2026-10-20T15:00:00.000Z";

function newDemo(): DemoDb {
  return createDemoDb((s) => {
    setConfig(s, "docena_fudo_id", 212);
    setConfig(s, "docena_unidades", 12);
    setConfig(s, "empanada_gustos_map", {});
    const prod = (id: string, name: string, fudo_id: number, active = true) =>
      s.products.push({ id, category_id: null, name, description: "", price: 1000, image_url: "", is_active: active, points_per_100: null, fudo_id, show_in_portal: 1, source: "fudo", created_at: now, updated_at: now });
    prod("p-promo", "Promo familiar", 50);
    prod("p-docena", "Promo docena", 212);
    prod("p-muzza", "Pizza muzzarella", 400);
    prod("p-cuatro", "Pizza 4 quesos", 401);
    prod("p-vieja", "Pizza vieja", 402, false);
    s.fudo_modifier_options.push({ fudo_id: 7, group_fudo_id: 1, product_fudo_id: 300, name: "Pepsi", price_cents: 0, position: 0, is_active: true });
  });
}

const save = (demo: DemoDb, groups: Array<{ id?: number; name: string; quantity: number; items: number[] }>, product = 50) =>
  savePromoOptions(demo.db, promoOptionsInputSchema.parse({ product_fudo_id: product, groups }));

describe("savePromoOptions", () => {
  it("guarda grupos con productos de Fudo (products y fudo_modifier_options) y los lista", async () => {
    const demo = newDemo();
    await save(demo, [{ name: "Pizza", quantity: 1, items: [400, 401] }, { name: "Bebida", quantity: 1, items: [300] }]);
    const { promos, catalog } = await loadAdminPromoOptions(demo.db);
    const promo = promos.find((p) => p.fudo_id === 50)!;
    assert.deepEqual(promo.groups.map((g) => [g.name, g.quantity, g.items.map((i) => i.name)]), [["Pizza", 1, ["Pizza muzzarella", "Pizza 4 quesos"]], ["Bebida", 1, ["Pepsi"]]]);
    assert.deepEqual(promo.problems, []);
    assert.ok(catalog.some((c) => c.fudo_id === 300 && c.name === "Pepsi"));
    assert.ok(!catalog.some((c) => c.fudo_id === 402), "un producto inactivo no es elegible");
    assert.ok(!promos.some((p) => p.fudo_id === 212), "la docena no se configura");
  });

  it("al guardar de nuevo conserva los ids de lo que sigue igual y borra lo que se quitó", async () => {
    const demo = newDemo();
    await save(demo, [{ name: "Pizza", quantity: 1, items: [400, 401] }]);
    const before = (await loadAdminPromoOptions(demo.db)).promos.find((p) => p.fudo_id === 50)!.groups[0]!;
    await save(demo, [{ id: before.id, name: "Pizzas", quantity: 2, items: [401, 300] }]);
    const after = (await loadAdminPromoOptions(demo.db)).promos.find((p) => p.fudo_id === 50)!.groups[0]!;
    assert.equal(after.id, before.id);
    assert.equal(after.name, "Pizzas");
    assert.equal(after.quantity, 2);
    assert.equal(after.items.find((i) => i.fudo_id === 401)!.id, before.items.find((i) => i.fudo_id === 401)!.id);
    assert.deepEqual(after.items.map((i) => i.fudo_id), [401, 300]);
    await save(demo, []);
    assert.equal(demo.store.promo_option_groups.length, 0);
    assert.equal(demo.store.promo_option_items.length, 0);
  });

  it("rechaza lo que no viene de Fudo, lo inactivo, repetidos y grupos vacíos sin guardar nada", async () => {
    const demo = newDemo();
    await assert.rejects(save(demo, [{ name: "X", quantity: 1, items: [9999] }]), (e: unknown) => e instanceof PromoOptionsError && /no viene de Fudo/.test(e.message));
    await assert.rejects(save(demo, [{ name: "X", quantity: 1, items: [402] }]), /ya no está activo en Fudo/);
    await assert.rejects(save(demo, [{ name: "X", quantity: 1, items: [400, 400] }]), /repetido/);
    await assert.rejects(save(demo, [{ name: "X", quantity: 1, items: [] }]), /al menos un producto/);
    await assert.rejects(save(demo, [{ name: "X", quantity: 1, items: [400] }], 212), /no existe o ya no está activa/);
    assert.equal(demo.store.promo_option_groups.length, 0);
  });

  it("el esquema exige cantidad entera de 1 a 50 y nombre", () => {
    const parse = (g: unknown) => promoOptionsInputSchema.safeParse({ product_fudo_id: 50, groups: [g] }).success;
    assert.equal(parse({ name: "A", quantity: 0, items: [1] }), false);
    assert.equal(parse({ name: "A", quantity: 1.5, items: [1] }), false);
    assert.equal(parse({ name: "A", quantity: 51, items: [1] }), false);
    assert.equal(parse({ name: "  ", quantity: 1, items: [1] }), false);
    assert.equal(parse({ name: "A", quantity: 6, items: [1] }), true);
  });

  it("avisa cuando un grupo se quedó sin productos activos", async () => {
    const demo = newDemo();
    await save(demo, [{ name: "Pizza", quantity: 1, items: [400] }]);
    demo.store.products.find((p) => p.id === "p-muzza")!.is_active = false;
    const promo = (await loadAdminPromoOptions(demo.db)).promos.find((p) => p.fudo_id === 50)!;
    assert.match(promo.problems[0]!.message, /sin productos activos/);
  });
});

const { createTestDb } = await import("./helpers/sqlite-d1.ts");
const { applyPromoSave } = await import("../src/lib/data/promo-options-sql.ts");
const { planPromoSave } = await import("../src/lib/promo-options-plan.ts");


describe("guardado atómico en D1", () => {
  const rows = (db: ReturnType<typeof createTestDb>, table: string) => db.raw.prepare(`SELECT * FROM ${table} ORDER BY id`).all() as Array<Record<string, number | string>>;
  const taken = () => ({ groups: new Set<number>(), items: new Set<number>() });

  it("aplica el plan en un batch y conserva los ids al volver a guardar", async () => {
    const db = createTestDb();
    await applyPromoSave(db, planPromoSave({ groups: [], items: [] }, { product_fudo_id: 50, groups: [{ name: "Pizza", quantity: 1, items: [400, 401] }] }, taken()));
    const [group] = rows(db, "promo_option_groups");
    const items = rows(db, "promo_option_items");
    assert.equal(items.length, 2);
    const again = planPromoSave(
      { groups: [{ id: Number(group!.id) }], items: items.map((i) => ({ id: Number(i.id), group_id: Number(i.group_id), product_fudo_id: Number(i.product_fudo_id) })) },
      { product_fudo_id: 50, groups: [{ id: Number(group!.id), name: "Pizzas", quantity: 2, items: [401, 402] }] },
      taken(),
    );
    await applyPromoSave(db, again);
    assert.equal(rows(db, "promo_option_groups")[0]!.id, group!.id);
    assert.deepEqual(rows(db, "promo_option_items").map((i) => i.product_fudo_id).sort(), [401, 402]);
    assert.equal(rows(db, "promo_option_items").find((i) => i.product_fudo_id === 401)!.id, items.find((i) => i.product_fudo_id === 401)!.id);
  });

  it("si una sentencia falla no queda nada a medias", async () => {
    const db = createTestDb();
    await applyPromoSave(db, planPromoSave({ groups: [], items: [] }, { product_fudo_id: 50, groups: [{ name: "Pizza", quantity: 1, items: [400] }] }, taken()));
    const before = JSON.stringify([rows(db, "promo_option_groups"), rows(db, "promo_option_items")]);
    const [group] = rows(db, "promo_option_groups");
    // El segundo insert repite el id del primero: el batch entero se revierte, también el cambio de nombre previo.
    const ops = [
      { kind: "updateGroup" as const, id: Number(group!.id), name: "Cambiado", quantity: 5, position: 0 },
      { kind: "insertItem" as const, id: 7, groupId: Number(group!.id), productFudoId: 9, position: 1 },
      { kind: "insertItem" as const, id: 7, groupId: Number(group!.id), productFudoId: 10, position: 2 },
    ];
    await assert.rejects(applyPromoSave(db, ops));
    assert.equal(JSON.stringify([rows(db, "promo_option_groups"), rows(db, "promo_option_items")]), before);
  });

  it("borrar un grupo borra sus productos (cascada)", async () => {
    const db = createTestDb();
    await applyPromoSave(db, planPromoSave({ groups: [], items: [] }, { product_fudo_id: 50, groups: [{ name: "Pizza", quantity: 1, items: [400, 401] }] }, taken()));
    const g = rows(db, "promo_option_groups")[0]!;
    db.raw.prepare("DELETE FROM promo_option_groups WHERE id = ?").run(g.id as number);
    assert.equal(rows(db, "promo_option_items").length, 0);
  });
});

describe("tope de opciones por unidad", () => {
  const parse = (...q: number[]) => promoOptionsInputSchema.safeParse({ product_fudo_id: 50, groups: q.map((quantity, i) => ({ name: `G${i}`, quantity, items: [1] })) });

  it("«24 empanadas + 2 gaseosas» entra; más de 30 en total no, con mensaje claro", () => {
    assert.equal(parse(24, 2).success, true);
    assert.equal(parse(30).success, true);
    const over = parse(24, 7);
    assert.equal(over.success, false);
    assert.match(over.error!.issues[0]!.message, /hasta 30 productos elegidos por unidad.*ahora hay 31/);
    assert.equal(parse(31).success, false);
  });
});

describe("reinicio del demo", () => {
  it("resetStore deja vacías las tablas de grupos propios de las promos", async () => {
    const { getStore, resetStore } = await import("../src/lib/demo/store.ts");
    getStore().promo_option_groups.push({ id: 1, product_fudo_id: 50, name: "X", quantity: 1, position: 0 });
    getStore().promo_option_items.push({ id: 1, group_id: 1, product_fudo_id: 400, position: 0 });
    resetStore();
    assert.equal(getStore().promo_option_groups.length, 0);
    assert.equal(getStore().promo_option_items.length, 0);
  });
});
