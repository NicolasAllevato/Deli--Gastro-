/** El menú del bot publica los grupos propios de la promo (admin) en lugar de los de Fudo, con ids que no chocan. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { toolsFor } from "../workers/whatsapp-bot/src/bot/tools.ts";
import { settingsFromConfig } from "../workers/whatsapp-bot/src/bot/settings.ts";
import { MAX_TOOL_RESULT_CAP } from "../workers/whatsapp-bot/src/ai/responder.ts";
import { d1BotRepo } from "../workers/whatsapp-bot/src/repo/d1.ts";
import { openSimDb, seedWorld } from "../scripts/simulador/mundo.ts";
import { CUSTOM_ID_BASE } from "../src/lib/promo-options.ts";

function world() {
  const db = openSimDb(":memory:");
  seedWorld(db);
  db.raw.exec("DELETE FROM carta_items; DELETE FROM carta_secciones");
  const cat = (db.raw.prepare("SELECT id FROM categories LIMIT 1").get() as { id: string }).id;
  const prod = db.raw.prepare("INSERT INTO products (id, category_id, name, price_cents, is_active, show_in_portal, fudo_id) VALUES (?, ?, ?, ?, 1, 1, ?)");
  prod.run("promo-1", cat, "Promo 2 pizzas + bebidas", 3000000, 50);
  prod.run("bebida-1", cat, "Pepsi 500", 100000, 300);
  prod.run("pizza-1", cat, "Pizza muzzarella", 1200000, 400);
  db.raw.prepare("INSERT INTO fudo_modifier_groups (fudo_id, name, min_qty, max_qty, required) VALUES (9, 'bebidas promo', 2, 2, 1)").run();
  db.raw.prepare("INSERT INTO fudo_modifier_options (fudo_id, group_fudo_id, product_fudo_id, name, position) VALUES (30, 9, 300, 'Coca-Cola', 2)").run();
  db.raw.prepare("INSERT INTO fudo_product_groups (product_fudo_id, group_fudo_id) VALUES (50, 9)").run();
  db.raw.prepare("INSERT INTO promo_option_groups (id, product_fudo_id, name, quantity, position) VALUES (5, 50, 'Pizza', 1, 0), (6, 50, 'Bebida', 2, 1)").run();
  db.raw.prepare("INSERT INTO promo_option_items (id, group_id, product_fudo_id, position) VALUES (1, 5, 400, 0), (2, 6, 300, 0), (3, 6, 777, 1)").run();
  return db;
}

describe("bot: grupos propios de la promo", () => {
  it("apunta a sus grupos propios y no a los de Fudo; lo incluido (un solo producto) no se pregunta", async () => {
    const menu = await d1BotRepo(world()).menu();
    assert.deepEqual(menu.find((p) => p.id === "promo-1")?.groups, [CUSTOM_ID_BASE + 6]);
  });

  it("con solo lo incluido siguen las bebidas de Fudo", async () => {
    const db = world();
    db.raw.exec("DELETE FROM promo_option_items WHERE group_id = 6; DELETE FROM promo_option_groups WHERE id = 6;");
    assert.deepEqual((await d1BotRepo(db).menu()).find((p) => p.id === "promo-1")?.groups, [9]);
  });

  it("optionGroups: nombres de Fudo, cantidad exacta, solo activos; un grupo sin activos queda vacío", async () => {
    const groups = await d1BotRepo(world()).optionGroups!();
    assert.equal(groups[String(CUSTOM_ID_BASE + 5)], undefined);
    // 777 no existe en Fudo: no se ofrece; 300 es un producto activo.
    assert.deepEqual(groups[String(CUSTOM_ID_BASE + 6)]?.options, [{ id: CUSTOM_ID_BASE + 2, name: "Pepsi 500" }]);
    assert.equal(groups["9"]?.name, "bebidas promo");
  });

  it("sin la tabla (migración 0053 sin aplicar) rige lo de Fudo", async () => {
    const db = world();
    db.raw.exec("DROP TABLE promo_option_items; DROP TABLE promo_option_groups;");
    const repo = d1BotRepo(db);
    assert.deepEqual((await repo.menu()).find((p) => p.id === "promo-1")?.groups, [9]);
    assert.equal(Object.keys(await repo.optionGroups!()).some((k) => Number(k) >= CUSTOM_ID_BASE), false);
  });
});

describe("bot: 25 promos con 7 gustos y 6 bebidas cada una", () => {
  const GUSTOS = ["Carne cortada a cuchillo", "Jamón y queso", "Pollo", "Verdura", "Humita", "Caprese", "Cebolla y queso"];
  const BEBIDAS = ["Coca-Cola 1.5L", "Sprite 1.5L", "Fanta 1.5L", "Agua mineral", "Cerveza Quilmes", "Pepsi 1.5L"];

  function big(promos = 25) {
    const db = openSimDb(":memory:");
    seedWorld(db);
    db.raw.exec("DELETE FROM carta_items; DELETE FROM carta_secciones");
    const cat = (db.raw.prepare("SELECT id FROM categories LIMIT 1").get() as { id: string }).id;
    const prod = db.raw.prepare("INSERT INTO products (id, category_id, name, price_cents, is_active, show_in_portal, fudo_id) VALUES (?, ?, ?, ?, 1, ?, ?)");
    [...GUSTOS, ...BEBIDAS].forEach((n, i) => prod.run(`el${i}`, cat, n, 100000, 0, 5000 + i));
    let item = 1;
    for (let k = 0; k < promos; k++) {
      prod.run(`promo${k}`, cat, `Promo ${k} docena de empanadas + bebidas`, 3000000, 1, 900 + k);
      db.raw.prepare("INSERT INTO promo_option_groups (id, product_fudo_id, name, quantity, position) VALUES (?, ?, 'Empanadas', 12, 0), (?, ?, 'Bebida', 2, 1)").run(k * 2 + 1, 900 + k, k * 2 + 2, 900 + k);
      GUSTOS.forEach((_, i) => db.raw.prepare("INSERT INTO promo_option_items (id, group_id, product_fudo_id, position) VALUES (?, ?, ?, ?)").run(item++, k * 2 + 1, 5000 + i, i));
      BEBIDAS.forEach((_, i) => db.raw.prepare("INSERT INTO promo_option_items (id, group_id, product_fudo_id, position) VALUES (?, ?, ?, ?)").run(item++, k * 2 + 2, 5000 + GUSTOS.length + i, i));
    }
    return db;
  }
  const tool = (db: ReturnType<typeof big>, name: string) =>
    toolsFor("consulta_menu", d1BotRepo(db), { id: "c", phone: "1", clientId: null, displayName: null, humanTakeover: false }, settingsFromConfig({}), Date.now, {} as never).find((t) => t.name === name)!;

  it("get_promos_hoy trae todas las opciones con su option_id, sin cortar el JSON", async () => {
    const t = tool(big(), "get_promos_hoy");
    const text = JSON.stringify(await t.run({}));
    assert.ok(text.length <= Math.min(t.maxResultChars ?? 6000, MAX_TOOL_RESULT_CAP), `mide ${text.length}`);
    const out = JSON.parse(text) as { promos: unknown[]; grupos_de_opciones: Record<string, { opciones: Array<[number, string]> }>; promos_sin_opciones?: string[] };
    assert.equal(out.promos.length, 25);
    assert.equal(out.promos_sin_opciones, undefined);
    assert.equal(Object.keys(out.grupos_de_opciones).length, 50);
    assert.equal(out.grupos_de_opciones[String(CUSTOM_ID_BASE + 1)]!.opciones.length, 7);
    assert.equal(out.grupos_de_opciones[String(CUSTOM_ID_BASE + 2)]!.opciones.length, 6);
  });

  it("get_menu: si con las opciones no entra, van sin ellas y con aviso (nunca truncado)", async () => {
    const t = tool(big(), "get_menu");
    const text = JSON.stringify(await t.run({}));
    assert.ok(text.length <= Math.min(t.maxResultChars ?? 6000, MAX_TOOL_RESULT_CAP), `mide ${text.length}`);
    const out = JSON.parse(text) as { grupos_de_opciones?: unknown; aviso_opciones?: string };
    assert.ok(out.grupos_de_opciones !== undefined || /get_promos_hoy/.test(out.aviso_opciones ?? ""));
  });

  it("si ni get_promos_hoy alcanza, entran las promos que caben y las demás se avisan por nombre", async () => {
    const { fitPromos } = await import("../workers/whatsapp-bot/src/bot/tools.ts");
    const promos = [{ name: "A" }, { name: "B" }];
    const grupos = { "1": { opciones: ["x".repeat(500)] }, "2": { opciones: ["y".repeat(500)] } };
    const out = fitPromos(promos, [[1], [2]], grupos, {}, 700) as { promos: unknown[]; promos_sin_opciones: string[]; aviso_opciones: string };
    assert.equal(out.promos.length, 1);
    assert.deepEqual(out.promos_sin_opciones, ["B"]);
    assert.match(out.aviso_opciones, /No entraron: B/);
  });
});
