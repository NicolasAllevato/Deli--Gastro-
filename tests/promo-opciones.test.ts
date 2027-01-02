/** Opciones de una promo definidas en el admin: validación, precio $0, reemplazo de los grupos de Fudo y formato guardado. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createDemoDb, setConfig, type DemoDb } from "./helpers/demo-db.ts";

const { confirmOrder, quoteOrder, isActionError } = await import("../src/lib/agent/order-actions.ts");
const { priceOrder } = await import("../src/lib/orders-create.ts");
const { pointsForLines } = await import("../src/lib/orders.ts");
const { loadModifierCatalog } = await import("../src/lib/order-options-server.ts");
const { buildProductOptions, selectionProblem } = await import("../src/lib/portal-options.ts");
const { loadPortalProductOptions } = await import("../src/lib/portal-options-server.ts");
const { CUSTOM_ID_BASE, overlayPromoGroups, promoOptionProblems } = await import("../src/lib/promo-options.ts");

const T0 = new Date("2026-10-20T15:00:00.000Z");
const CONV = "11111111-1111-4111-8111-111111111111";
const NEAR = { label: "1234, Avenida Corrientes, San Nicolás, CABA", lat: -34.6037, lng: -58.3816 };
const CARNE = "c0000000-0000-4000-8000-000000000001";
const JAMON = "c0000000-0000-4000-8000-000000000002";
const DOCENA = "d0000000-0000-4000-8000-000000000000";
const PROMO = "e0000000-0000-4000-8000-000000000000";
const MUZZA = "f0000000-0000-4000-8000-000000000001";
const PROMO_FUDO = 50;

const G_EMP = 11;
const G_BEB = 12;
const I_CARNE = 21;
const I_JAMON = 22;
const I_PEPSI = 23;
const I_LATA = 24;
const opt = (itemId: number) => CUSTOM_ID_BASE + itemId;

function newDemo(mutate?: (s: DemoDb["store"]) => void): DemoDb {
  return createDemoDb((s) => {
    setConfig(s, "horario_apertura", "00:00");
    setConfig(s, "horario_cierre", "23:59");
    setConfig(s, "docena_fudo_id", 212);
    setConfig(s, "docena_unidades", 12);
    setConfig(s, "empanada_gustos_map", { "31": 200, "32": 197 });
    s.wa_conversations.push({
      id: CONV, client_phone: "5491155550101", contact_name: "Sofía", client_id: null, state: {},
      human_takeover: false, last_inbound_at: null, updated_at: T0.toISOString(), created_at: T0.toISOString(),
    });
    const prod = (id: string, name: string, price: number, fudo_id: number, points: number | null = null) =>
      s.products.push({ id, category_id: null, name, description: "", price, image_url: "", is_active: true, points_per_100: points, fudo_id, show_in_portal: 1, source: "fudo", created_at: T0.toISOString(), updated_at: T0.toISOString() });
    prod(CARNE, "Empanada de carne", 3000, 31, 50);
    prod(JAMON, "Empanada de jamón y queso", 3000, 32);
    prod(DOCENA, "Docena de empanadas", 30000, 212);
    prod(PROMO, "Promo familiar", 39000, PROMO_FUDO);
    prod(MUZZA, "Pizza muzzarella", 12000, 400);
    s.fudo_modifier_groups.push({ fudo_id: 3, name: "bebidas promo", min_qty: 2, max_qty: 2, required: 0, kind: "EXTRAS" });
    s.fudo_modifier_options.push(
      { fudo_id: 10, group_fudo_id: 3, product_fudo_id: 300, name: "Pepsi", price_cents: 0, position: 0, is_active: true },
      { fudo_id: 11, group_fudo_id: 3, product_fudo_id: 301, name: "Sprite", price_cents: 50000, position: 1, is_active: true },
      { fudo_id: 99, group_fudo_id: 3, product_fudo_id: 500, name: "Lata de Coca", price_cents: 0, position: 2, is_active: true },
    );
    s.fudo_product_groups.push({ product_fudo_id: PROMO_FUDO, group_fudo_id: 3 });
    s.promo_option_groups.push(
      { id: G_EMP, product_fudo_id: PROMO_FUDO, name: "Empanadas", quantity: 6, position: 0 },
      { id: G_BEB, product_fudo_id: PROMO_FUDO, name: "Bebida", quantity: 1, position: 1 },
    );
    s.promo_option_items.push(
      { id: I_CARNE, group_id: G_EMP, product_fudo_id: 31, position: 0 },
      { id: I_JAMON, group_id: G_EMP, product_fudo_id: 32, position: 1 },
      { id: I_PEPSI, group_id: G_BEB, product_fudo_id: 300, position: 0 },
      { id: I_LATA, group_id: G_BEB, product_fudo_id: 301, position: 1 },
    );
    mutate?.(s);
  });
}

const deps = (demo: DemoDb, messageId: string) => ({ db: demo.db, conversationId: CONV, messageId, now: () => T0, geocode: async () => [NEAR], gateway: () => null });
const valid = [{ option_id: opt(I_CARNE), qty: 4 }, { option_id: opt(I_JAMON), qty: 2 }, { option_id: opt(I_PEPSI), qty: 1 }];
const quote = (demo: DemoDb, items: Array<{ product_id: string; qty: number; options?: Array<{ option_id: number; qty: number }> }>) =>
  quoteOrder(deps(demo, "w1"), { items, address: "Av. Corrientes 1234" });

describe("grupos propios de la promo: validación", () => {
  it("6 empanadas y 1 bebida: el total sigue siendo el de la promo", async () => {
    const r = await quote(newDemo(), [{ product_id: PROMO, qty: 1, options: valid }]);
    assert.ok(!isActionError(r), JSON.stringify(r));
    assert.equal(r.subtotal, 39000);
    assert.deepEqual(r.lines[0]!.options, [{ name: "Empanada de carne", qty: 4 }, { name: "Empanada de jamón y queso", qty: 2 }, { name: "Pepsi", qty: 1 }]);
  });

  it("24 empanadas + 2 gaseosas entran (tope de 30 por unidad)", async () => {
    const demo = newDemo((st) => {
      st.promo_option_groups.find((g) => g.id === G_EMP)!.quantity = 24;
      st.promo_option_groups.find((g) => g.id === G_BEB)!.quantity = 2;
    });
    const r = await quote(demo, [{ product_id: PROMO, qty: 1, options: [{ option_id: opt(I_CARNE), qty: 24 }, { option_id: opt(I_PEPSI), qty: 2 }] }]);
    assert.ok(!isActionError(r), JSON.stringify(r));
    assert.equal(r.subtotal, 39000);
  });

  it("2 unidades: $78.000 y las opciones siguen siendo por unidad", async () => {
    const r = await quote(newDemo(), [{ product_id: PROMO, qty: 2, options: valid }]);
    assert.ok(!isActionError(r), JSON.stringify(r));
    assert.equal(r.subtotal, 78000);
  });

  it("los grupos propios reemplazan a «bebidas promo» de Fudo (que pedía 2)", async () => {
    const r = await quote(newDemo(), [{ product_id: PROMO, qty: 1, options: [{ option_id: 10, qty: 2 }] }]);
    assert.ok(isActionError(r));
    assert.match(r.error, /no corresponde/);
  });

  it("cantidad exacta: faltan o sobran", async () => {
    const demo = newDemo();
    const short = await quote(demo, [{ product_id: PROMO, qty: 1, options: [{ option_id: opt(I_CARNE), qty: 5 }, { option_id: opt(I_PEPSI), qty: 1 }] }]);
    assert.ok(isActionError(short));
    assert.match(short.error, /Faltan opciones.*exactamente 6 de «Empanadas» \(hay 5\)/);
    const extra = await quote(demo, [{ product_id: PROMO, qty: 1, options: [...valid, { option_id: opt(I_LATA), qty: 1 }] }]);
    assert.ok(isActionError(extra));
    assert.match(extra.error, /Sobran opciones.*exactamente 1 de «Bebida»/);
  });

  it("sin elegir nada pide las opciones (es obligatorio)", async () => {
    const r = await quote(newDemo(), [{ product_id: PROMO, qty: 1 }]);
    assert.ok(isActionError(r));
    assert.match(r.error, /exactamente 6 de «Empanadas»/);
  });

  it("un grupo propio sin productos activos no pasa en silencio", async () => {
    const demo = newDemo((s) => {
      s.products.find((p) => p.id === CARNE)!.is_active = false;
      s.products.find((p) => p.id === JAMON)!.is_active = false;
    });
    const r = await quote(demo, [{ product_id: PROMO, qty: 1, options: [{ option_id: opt(I_PEPSI), qty: 1 }] }]);
    assert.ok(isActionError(r));
    assert.match(r.error, /no se puede pedir por ahora: «Empanadas» no tiene productos disponibles/);
  });

  it("un producto elegible que se desactiva deja de poder elegirse", async () => {
    const demo = newDemo((s) => { s.products.find((p) => p.id === JAMON)!.is_active = false; });
    const r = await quote(demo, [{ product_id: PROMO, qty: 1, options: [{ option_id: opt(I_CARNE), qty: 4 }, { option_id: opt(I_JAMON), qty: 2 }, { option_id: opt(I_PEPSI), qty: 1 }] }]);
    assert.ok(isActionError(r));
    assert.match(r.error, /no corresponde/);
  });

  it("sin las tablas de grupos propios rige lo de Fudo", async () => {
    const demo = newDemo((s) => { s.promo_option_groups = []; s.promo_option_items = []; });
    const r = await quote(demo, [{ product_id: PROMO, qty: 1, options: [{ option_id: 10, qty: 1 }, { option_id: 11, qty: 1 }] }]);
    assert.ok(!isActionError(r), JSON.stringify(r));
  });

  it("la docena nunca se reemplaza aunque tenga grupos propios", async () => {
    const demo = newDemo((s) => {
      s.promo_option_groups.push({ id: 30, product_fudo_id: 212, name: "Otra", quantity: 1, position: 0 });
      s.fudo_modifier_groups.push({ fudo_id: 1, name: "Elige tu Relleno", min_qty: null, max_qty: 1, required: 0, kind: "EXTRAS" });
      s.fudo_modifier_options.push({ fudo_id: 1, group_fudo_id: 1, product_fudo_id: 200, name: "Carne", price_cents: 0, position: 0, is_active: true });
      s.fudo_product_groups.push({ product_fudo_id: 212, group_fudo_id: 1 });
    });
    const r = await quote(demo, [{ product_id: DOCENA, qty: 1, options: [{ option_id: 1, qty: 12 }] }]);
    assert.ok(!isActionError(r), JSON.stringify(r));
  });
});

describe("grupos propios de la promo: pedido guardado", () => {
  it("order_items: elegidos a $0, subitem si el producto es de un grupo de Fudo de la promo, ítem aparte si no; total sin sumar", async () => {
    const demo = newDemo();
    const q = await quote(demo, [{ product_id: PROMO, qty: 2, options: valid }]);
    assert.ok(!isActionError(q), JSON.stringify(q));
    const c = await confirmOrder(deps(demo, "w2"), { payment_method: "Efectivo" });
    assert.ok(!isActionError(c), JSON.stringify(c));
    const line = demo.store.order_items.find((i) => i.product_id === PROMO)!;
    assert.equal(Number(line.unit_price), 39000);
    const options = line.fudo_options as Array<Record<string, unknown>>;
    assert.ok(options.every((o) => o.price === 0));
    // Pepsi (300) está en el grupo nativo 3 de la promo: va como subitem de ese grupo.
    const pepsi = options.find((o) => o.name === "Pepsi")!;
    assert.equal(pepsi.group_fudo_id, 3);
    assert.equal(pepsi.as_item, undefined);
    // Las empanadas no pertenecen a ningún grupo nativo de la promo: ítem aparte.
    const carne = options.find((o) => o.fudo_product_id === 31)!;
    assert.equal(carne.group_fudo_id, null);
    assert.equal(carne.as_item, true);
    assert.equal(carne.product_id, CARNE);
    assert.equal(carne.group_name, "Empanadas");
    assert.equal(carne.option_fudo_id, opt(I_CARNE));
    const order = demo.store.orders.at(-1)!;
    assert.equal(Number(order.total), 78000 + Number(order.delivery_fee));
    assert.match(String(order.items_desc), /Promo familiar \(4 Empanada de carne, 2 Empanada de jamón y queso, 1 Pepsi\)/);
  });

  it("los elegidos no suman puntos aunque el producto tenga puntos propios", async () => {
    const priced = await priceOrder(newDemo().db, [{ productId: PROMO, qty: 1, options: valid }], null);
    assert.ok(priced.ok, JSON.stringify(priced));
    // La empanada de carne rinde 50 puntos por $100, pero dentro de la promo no cuenta: la promo no tiene tasa.
    assert.equal(pointsForLines(priced.value.lines), 0);
  });

  it("un suelto igual a uno elegido conserva su precio", async () => {
    const r = await quote(newDemo(), [{ product_id: PROMO, qty: 1, options: valid }, { product_id: CARNE, qty: 1 }]);
    assert.ok(!isActionError(r), JSON.stringify(r));
    assert.equal(r.subtotal, 39000 + 3000);
  });
});

describe("portal: opciones de la promo", () => {
  it("grupos exactos y, si uno queda vacío, la promo no se puede pedir", async () => {
    const demo = newDemo();
    const catalog = await loadModifierCatalog(demo.db, [PROMO_FUDO]);
    const po = buildProductOptions(catalog, PROMO_FUDO, { isDocena: false, units: 0 })!;
    assert.deepEqual(po.groups.map((g) => [g.name, g.min, g.max, g.exact]), [["Empanadas", 6, 6, true], ["Bebida", 1, 1, true]]);
    assert.equal(selectionProblem(po, {}), "Faltan 6 de «Empanadas»");
    assert.equal(selectionProblem(po, Object.fromEntries([[opt(I_CARNE), 6], [opt(I_PEPSI), 1]])), null);

    const empty = newDemo((s) => { for (const p of s.products) if (p.fudo_id === 300 || p.fudo_id === 301) p.is_active = false; s.fudo_modifier_options.forEach((o) => { o.is_active = false; }); });
    const cat2 = await loadModifierCatalog(empty.db, [PROMO_FUDO]);
    const po2 = buildProductOptions(cat2, PROMO_FUDO, { isDocena: false, units: 0 })!;
    assert.match(po2.unavailable ?? "", /«Bebida» no tiene productos disponibles/);
    assert.match(selectionProblem(po2, {}) ?? "", /no tiene productos disponibles/);
  });
});

describe("si no se pueden leer los grupos propios", () => {
  /** Misma base, pero la tabla de grupos propios falla con `message`. */
  function failing(demo: DemoDb, message: string): DemoDb["db"] {
    return {
      from: (table: string) =>
        table === "promo_option_groups"
          ? { select: () => ({ in: async () => ({ data: null, error: { message } }) }) }
          : (demo.db as unknown as { from: (t: string) => unknown }).from(table),
    } as unknown as DemoDb["db"];
  }

  it("sin la tabla (0053 sin aplicar) rige lo de Fudo", async () => {
    const demo = newDemo();
    const r = await priceOrder(failing(demo, "D1_ERROR: no such table: promo_option_groups"), [{ productId: PROMO, qty: 1, options: [{ option_id: 10, qty: 1 }, { option_id: 11, qty: 1 }] }], null);
    assert.ok(r.ok, JSON.stringify(r));
  });

  it("con cualquier otro error el pedido se rechaza con un mensaje claro: nunca se pide una promo sin elegir", async () => {
    const demo = newDemo();
    const r = await priceOrder(failing(demo, "D1_ERROR: timeout"), [{ productId: PROMO, qty: 1 }], null);
    assert.ok(!r.ok);
    assert.equal(r.code, "options_unavailable");
    assert.match(r.message, /No pudimos cargar las opciones de las promos/);
  });

  it("en el portal la promo queda no disponible y no se puede agregar", async () => {
    const demo = newDemo();
    const out = await loadPortalProductOptions(failing(demo, "D1_ERROR: timeout"), [{ id: PROMO, fudo_id: PROMO_FUDO, name: "Promo familiar" }, { id: CARNE, fudo_id: 31, name: "Empanada de carne" }], {});
    assert.match(out[PROMO]?.unavailable ?? "", /No pudimos cargar las opciones/);
    assert.equal(out[CARNE], undefined);
  });
});

describe("funciones puras", () => {
  it("promoOptionProblems avisa de grupos sin productos o sin activos", () => {
    const problems = promoOptionProblems([
      { name: "A", quantity: 1, items: [] },
      { name: "B", quantity: 1, items: [{ active: false }] },
      { name: "C", quantity: 1, items: [{ active: true }] },
    ]);
    assert.deepEqual(problems.map((p) => p.groupName), ["A", "B"]);
  });

  it("overlayPromoGroups no toca el catálogo original", () => {
    const native = { groupsByProduct: new Map([[1, [5]]]), groups: new Map(), options: new Map() };
    const next = overlayPromoGroups(native, { groups: [{ id: 1, product_fudo_id: 1, name: "G", quantity: 2, position: 0 }], items: [], eligible: new Map() });
    assert.deepEqual(native.groupsByProduct.get(1), [5]);
    assert.deepEqual(next.groupsByProduct.get(1), [CUSTOM_ID_BASE + 1]);
  });
});

describe("lo incluido en la promo (grupo de un solo producto)", () => {
  const G_PIZZA = 13;
  const I_PIZZA = 25;
  const withPizza = (quantity = 1, onlyIncluded = false) => (st: DemoDb["store"]) => {
    if (onlyIncluded) {
      st.promo_option_groups.splice(0);
      st.promo_option_items.splice(0);
    }
    st.promo_option_groups.push({ id: G_PIZZA, product_fudo_id: PROMO_FUDO, name: "Pizza", quantity, position: -1 });
    st.promo_option_items.push({ id: I_PIZZA, group_id: G_PIZZA, product_fudo_id: 400, position: 0 });
  };
  const PIZZA = { name: "Pizza muzzarella", qty: 1 };

  it("se agrega sola, primera y a $0, aunque el pedido no la mande", async () => {
    const r = await quote(newDemo(withPizza()), [{ product_id: PROMO, qty: 1, options: valid }]);
    assert.ok(!isActionError(r), JSON.stringify(r));
    assert.equal(r.subtotal, 39000);
    assert.deepEqual(r.lines[0]!.options?.[0], PIZZA);
    assert.equal(r.lines[0]!.options?.length, 4);
  });

  it("si el pedido también la manda (incluso de más) no se duplica", async () => {
    const r = await quote(newDemo(withPizza()), [{ product_id: PROMO, qty: 1, options: [...valid, { option_id: opt(I_PIZZA), qty: 2 }] }]);
    assert.ok(!isActionError(r), JSON.stringify(r));
    assert.deepEqual(r.lines[0]!.options?.filter((o) => o.name === PIZZA.name), [PIZZA]);
  });

  it("respeta la cantidad de la promo (2 pizzas) y sigue exigiendo el resto", async () => {
    const demo = newDemo(withPizza(2));
    const ok = await quote(demo, [{ product_id: PROMO, qty: 1, options: valid }]);
    assert.ok(!isActionError(ok));
    assert.equal(ok.lines[0]!.options?.[0]?.qty, 2);
    const missing = await quote(demo, [{ product_id: PROMO, qty: 1 }]);
    assert.ok(isActionError(missing));
    assert.match(missing.error, /Empanadas/);
  });

  it("solo lo incluido: las bebidas de Fudo se siguen pidiendo", async () => {
    const demo = newDemo(withPizza(1, true));
    const missing = await quote(demo, [{ product_id: PROMO, qty: 1 }]);
    assert.ok(isActionError(missing));
    assert.match(missing.error, /bebidas promo/);
    const ok = await quote(demo, [{ product_id: PROMO, qty: 1, options: [{ option_id: 10, qty: 2 }] }]);
    assert.ok(!isActionError(ok), JSON.stringify(ok));
    assert.deepEqual(ok.lines[0]!.options, [PIZZA, { name: "Pepsi", qty: 2 }]);
  });

  it("si la pizza no está activa, la promo no se puede pedir", async () => {
    const demo = newDemo((st) => { withPizza()(st); st.products.find((p) => p.id === MUZZA)!.is_active = false; });
    const r = await quote(demo, [{ product_id: PROMO, qty: 1, options: valid }]);
    assert.ok(isActionError(r));
    assert.match(r.error, /«Pizza» no tiene productos disponibles/);
  });

  it("el portal la muestra como incluida y el sitio no la ofrece para elegir", async () => {
    const { choicesFromCatalog } = await import("../src/lib/gambeta/promo-choices.ts");
    const catalog = await loadModifierCatalog(newDemo(withPizza()).db, [PROMO_FUDO]);
    const po = buildProductOptions(catalog, PROMO_FUDO, { isDocena: false, units: 12 })!;
    assert.deepEqual(po.included, ["1 Pizza muzzarella"]);
    assert.deepEqual(po.groups.map((g) => g.name), ["Empanadas", "Bebida"]);
    assert.deepEqual(choicesFromCatalog(catalog, PROMO_FUDO)?.map((g) => g.name), ["Empanadas", "Bebidas"]);
  });
});
