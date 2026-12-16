/** «Sin TACC» por producto e «Información para el cliente»: esquema de /api/config, ajustes del bot y herramientas. */
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import "./helpers/alias.ts";
import { createTestDb, seed, actors } from "./helpers/sqlite-d1.ts";
import * as cat from "../src/lib/data/catalog-admin.ts";
import { customerInfoFields } from "../src/lib/customer-info-config.ts";
import * as P from "../src/lib/auth/permissions.ts";
import { d1BotRepo } from "../workers/whatsapp-bot/src/repo/d1.ts";
import { CARTA_URL, settingsFromConfig } from "../workers/whatsapp-bot/src/bot/settings.ts";
import { menuMatchesForTema, toolsFor } from "../workers/whatsapp-bot/src/bot/tools.ts";
import { groupMenu } from "../workers/whatsapp-bot/src/bot/menu.ts";
import { seccionesDesdeCarta, seccionesDesdeCategorias } from "../src/lib/carta-pdf/build.ts";
import type { BotConversation } from "../workers/whatsapp-bot/src/repo/types.ts";

describe("claves de «Información para el cliente» en /api/config", () => {
  const schema = z.object(customerInfoFields).strict();
  it("acepta textos, vacíos y la demora entera", () => {
    assert.equal(schema.safeParse({ info_facturacion: "Factura A y B", info_propina: "", demora_pico_min: 20, info_alergenos: "Consultá" }).success, true);
    assert.equal(schema.safeParse({ demora_pico_min: 0 }).success, true);
  });
  it("rechaza textos largos, demora negativa o decimal y claves desconocidas", () => {
    assert.equal(schema.safeParse({ info_puntos: "x".repeat(501) }).success, false);
    assert.equal(schema.safeParse({ demora_pico_min: -1 }).success, false);
    assert.equal(schema.safeParse({ demora_pico_min: 12.5 }).success, false);
    assert.equal(schema.safeParse({ demora_pico_min: "20" }).success, false);
    assert.equal(schema.safeParse({ info_otra: "x" }).success, false);
  });
  it("cae en la misma sección de permisos que los datos del local", () => {
    const gerente = P.staffAccessOf({ staff_role: "gerente" });
    const cajero = P.staffAccessOf({ staff_role: "cajero" });
    const keys = ["info_facturacion", "demora_pico_min", "local_direccion"];
    assert.equal(P.canWriteConfigKeys(gerente, keys), P.canWriteConfigKeys(gerente, ["local_direccion"]));
    assert.equal(P.canWriteConfigKeys(cajero, keys), P.canWriteConfigKeys(cajero, ["local_direccion"]));
  });
});

describe("settingsFromConfig: customerInfo", () => {
  it("recorta los textos, deja null lo vacío y expone la carta fija", () => {
    const s = settingsFromConfig({ info_facturacion: "  Factura A  ", info_propina: "   ", demora_pico_min: 25, info_puntos: 7 });
    assert.equal(s.customerInfo.info_facturacion, "Factura A");
    assert.equal(s.customerInfo.info_propina, null);
    assert.equal(s.customerInfo.info_puntos, null);
    assert.equal(s.customerInfo.demora_pico_min, 25);
    assert.equal(s.cartaUrl, CARTA_URL);
    assert.equal(CARTA_URL, "https://pedidos.la-gambeta.com/carta");
  });
  it("sin nada cargado todo es null", () => {
    const s = settingsFromConfig({});
    assert.ok(Object.values(s.customerInfo).every((v) => v === null));
  });
});

describe("get_business_info: customer_info y menu_url", () => {
  const conversation: BotConversation = { id: "c1", phone: "5491100000001", clientId: null, displayName: null, humanTakeover: false };
  const infoTool = (config: Record<string, unknown>) => {
    const db = createTestDb();
    seed(db);
    const t = toolsFor("consulta_local", d1BotRepo(db), conversation, settingsFromConfig(config), () => Date.parse("2026-11-20T15:00:00Z")).find((x) => x.name === "get_business_info")!;
    return t;
  };

  it("incluye solo los campos cargados con nombres en inglés y el link de la carta", async () => {
    const t = infoTool({ info_facturacion: "Factura A", demora_pico_min: 30, info_alergenos: "Hay opciones sin TACC" });
    const out = (await t.run({ tema: "factura" })) as { customer_info?: Record<string, unknown>; menu_url: string; menu_url_note: string };
    assert.deepEqual(out.customer_info, { invoicing: "Factura A", peak_delay_minutes: 30, allergens: "Hay opciones sin TACC" });
    assert.equal(out.menu_url, "https://pedidos.la-gambeta.com/carta");
    assert.match(out.menu_url_note, /\?lang=en/);
    assert.match(out.menu_url_note, /\?lang=pt/);
  });
  it("sin datos cargados no manda customer_info pero sí el link", async () => {
    const out = (await infoTool({}).run({ tema: "x" })) as Record<string, unknown>;
    assert.equal("customer_info" in out, false);
    assert.equal(out.menu_url, CARTA_URL);
  });
  it("la descripción menciona los temas nuevos", () => {
    const d = infoTool({}).description;
    for (const word of ["facturación", "propina", "devoluciones", "puntos", "eventos", "Sin TACC", "menu_url"]) assert.match(d, new RegExp(word));
  });
});

describe("menuMatchesForTema con productos marcados", () => {
  const menu = [
    { id: "a", name: "Pizza de arroz", description: null, price: 15000, category: "Pizzas", sin_tacc: true },
    { id: "b", name: "Muzzarella", description: null, price: 12000, category: "Pizzas" },
    { id: "c", name: "Empanada (sin TACC)", description: null, price: 2000, category: "Empanadas" },
  ];
  it("«sin tacc», «celíaco» y «gluten» devuelven los marcados además de las coincidencias por texto", () => {
    for (const tema of ["tienen sin tacc?", "soy celíaca", "algo sin gluten"]) {
      const names = menuMatchesForTema(menu, tema).map((m) => m.name);
      assert.ok(names.includes("Pizza de arroz"), tema);
      assert.ok(!names.includes("Muzzarella"), tema);
    }
    assert.deepEqual(menuMatchesForTema(menu, "sin tacc").map((m) => m.name).sort(), ["Empanada (sin TACC)", "Pizza de arroz"]);
  });
  it("otros temas no traen los marcados", () => {
    assert.deepEqual(menuMatchesForTema(menu, "tienen pizza").map((m) => m.name), ["Pizza de arroz"]);
  });
  it("el menú del modelo marca sin_tacc solo cuando corresponde", () => {
    const items = groupMenu(menu.map((p) => ({ ...p, description: null })), false).flatMap((c) => c.productos);
    assert.equal(items.find((i) => i.name === "Pizza de arroz")?.sin_tacc, true);
    assert.equal("sin_tacc" in items.find((i) => i.name === "Muzzarella")!, false);
  });
});

describe("repo del bot y catálogo admin", () => {
  let db: ReturnType<typeof createTestDb>;
  beforeEach(() => {
    db = createTestDb();
    seed(db);
    db.raw.prepare("INSERT INTO products (id, name, price_cents, fudo_id, source, show_in_portal) VALUES ('p-fudo', 'De Fudo', 990000, 55, 'fudo', 1)").run();
  });

  it("menu() trae sin_tacc solo en los marcados", async () => {
    db.raw.prepare("UPDATE products SET sin_tacc = 1 WHERE id = 'p-fudo'").run();
    const menu = await d1BotRepo(db).menu();
    assert.equal(menu.find((p) => p.id === "p-fudo")?.sin_tacc, true);
    assert.ok(menu.filter((p) => p.id !== "p-fudo").every((p) => p.sin_tacc === undefined));
  });

  it("se puede marcar Sin TACC en un producto de Fudo sin tocar lo que manda Fudo", async () => {
    const r = await cat.updateProduct(db, actors.admin, "p-fudo", { sin_tacc: true, name: "Otro", price: 1 });
    assert.equal(r.status, "ok");
    if (r.status !== "ok") return;
    assert.equal(r.row.sin_tacc, true);
    assert.deepEqual(r.ignored.sort(), ["name", "price"]);
    assert.equal(r.row.name, "De Fudo");
  });

  it("solo sin_tacc en un producto de Fudo no queda bloqueado; alta lo guarda como 0/1", async () => {
    assert.equal((await cat.updateProduct(db, actors.admin, "p-fudo", { sin_tacc: false })).status, "ok");
    const base = { name: "Pizza arroz", description: "", price: 100, image_url: "", category_id: null, is_active: true, points_per_100: null };
    const a = await cat.createProduct(db, actors.admin, "00000000-0000-4000-8000-000000000001", { ...base, sin_tacc: true });
    const b = await cat.createProduct(db, actors.admin, "00000000-0000-4000-8000-000000000002", base);
    assert.equal(a.sin_tacc, true);
    assert.equal(b.sin_tacc, false);
  });
});

describe("carta: sello Sin TACC", () => {
  it("la carta estructurada marca la línea si alguno de sus productos es sin TACC", () => {
    const [s] = seccionesDesdeCarta([
      {
        titulo: "Pizzas", columnas: [], estilo: "lista", nota: null,
        items: [
          { nombre: "Arroz", nota: null, productos: [{ precio: 10, sin_tacc: true }] },
          { nombre: "Muzza", nota: null, productos: [{ precio: 8 }] },
        ],
      },
    ]);
    assert.equal(s.items[0].sinTacc, true);
    assert.equal("sinTacc" in s.items[1], false);
  });
  it("el respaldo por categorías también", () => {
    const [s] = seccionesDesdeCategorias([{ name: "A", price: 1, category_id: null, sin_tacc: true }, { name: "B", price: 1, category_id: null }], []);
    assert.equal(s.items.find((i) => i.nombre === "A")?.sinTacc, true);
    assert.equal(s.items.find((i) => i.nombre === "B")?.sinTacc, undefined);
  });
});
