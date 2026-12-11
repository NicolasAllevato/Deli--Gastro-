import { describe, it } from "node:test";
import assert from "node:assert/strict";

const { cartLineKey, optionsExtra, describeCartOptions, apiOptions } = await import("../src/lib/cart-line.ts");
const { buildModifierCatalog, validateLineOptions } = await import("../src/lib/order-options.ts");
const { buildProductOptions, selectionProblem, selectionToOptions } = await import("../src/lib/portal-options.ts");
const { orderItemSchema } = await import("../src/lib/client-order-schema.ts");

const UUID = "c0000000-0000-4000-8000-000000000001";
const DOCENA_FUDO = 212;
const PROMO_FUDO = 300;

const catalog = buildModifierCatalog({
  groups: [
    { fudo_id: 1, name: "Gustos", min_qty: null, max_qty: null },
    { fudo_id: 2, name: "Bebida", min_qty: 1, max_qty: 1 },
  ],
  options: [
    { fudo_id: 11, group_fudo_id: 1, product_fudo_id: 0, name: "Carne ($0)", price_cents: 0, position: 1, is_active: true },
    { fudo_id: 12, group_fudo_id: 1, product_fudo_id: 0, name: "Jamón y queso", price_cents: 0, position: 2, is_active: true },
    { fudo_id: 13, group_fudo_id: 1, product_fudo_id: 0, name: "Inactivo", price_cents: 0, position: 3, is_active: false },
    { fudo_id: 21, group_fudo_id: 2, product_fudo_id: 0, name: "Pepsi", price_cents: 0, position: 1, is_active: true },
    { fudo_id: 22, group_fudo_id: 2, product_fudo_id: 0, name: "Pepsi Black", price_cents: 150000, position: 2, is_active: true },
  ],
  productGroups: [
    { product_fudo_id: DOCENA_FUDO, group_fudo_id: 1 },
    { product_fudo_id: PROMO_FUDO, group_fudo_id: 2 },
  ],
});
const docenaInfo = { isDocena: true, units: 12 };
const noDocena = { isDocena: false, units: 12 };

describe("clave de línea del carrito", () => {
  it("sin opciones es el id del producto (compatible con carritos viejos)", () => {
    assert.equal(cartLineKey(UUID, undefined), UUID);
    assert.equal(cartLineKey(UUID, []), UUID);
  });

  it("las mismas opciones en distinto orden dan la misma clave", () => {
    const a = cartLineKey(UUID, [{ option_id: 12, qty: 6 }, { option_id: 11, qty: 6 }]);
    const b = cartLineKey(UUID, [{ option_id: 11, qty: 6 }, { option_id: 12, qty: 6 }]);
    assert.equal(a, b);
  });

  it("dos docenas con gustos distintos son líneas distintas", () => {
    const a = cartLineKey(UUID, [{ option_id: 11, qty: 12 }]);
    const b = cartLineKey(UUID, [{ option_id: 11, qty: 6 }, { option_id: 12, qty: 6 }]);
    assert.notEqual(a, b);
    assert.notEqual(a, UUID);
  });

  it("suma el extra de las opciones, resume y arma lo que va a la API", () => {
    const opts = [
      { option_id: 11, qty: 6, name: "Carne", unitPrice: 0 },
      { option_id: 22, qty: 1, name: "Pepsi Black", unitPrice: 1500 },
    ];
    assert.equal(optionsExtra(opts), 1500);
    assert.equal(describeCartOptions(opts), "6 Carne, 1 Pepsi Black");
    assert.deepEqual(apiOptions(opts), [{ option_id: 11, qty: 6 }, { option_id: 22, qty: 1 }]);
    assert.equal(apiOptions([]), undefined);
  });
});

describe("opciones del producto para el portal", () => {
  it("la docena muestra solo gustos activos, sin el sufijo de Fudo, y exige el total", () => {
    const po = buildProductOptions(catalog, DOCENA_FUDO, docenaInfo)!;
    assert.equal(po.requiredTotal, 12);
    assert.deepEqual(po.groups[0]!.options.map((o) => o.name), ["Carne", "Jamón y queso"]);
    assert.equal(po.groups[0]!.max, 12);
  });

  it("un producto sin grupos no tiene opciones", () => {
    assert.equal(buildProductOptions(catalog, 999, noDocena), null);
    assert.equal(buildProductOptions(catalog, null, noDocena), null);
  });

  it("docena: solo se puede agregar con exactamente 12", () => {
    const po = buildProductOptions(catalog, DOCENA_FUDO, docenaInfo)!;
    assert.equal(selectionProblem(po, { 11: 6, 12: 5 }), "Faltan 1");
    assert.equal(selectionProblem(po, { 11: 7, 12: 6 }), "Sobran 1");
    assert.equal(selectionProblem(po, { 11: 6, 12: 6 }), null);
  });

  it("promo: respeta el min y el max del grupo", () => {
    const po = buildProductOptions(catalog, PROMO_FUDO, noDocena)!;
    assert.match(selectionProblem(po, {}) ?? "", /Elegí 1/);
    assert.match(selectionProblem(po, { 21: 1, 22: 1 }) ?? "", /Hasta 1/);
    assert.equal(selectionProblem(po, { 22: 1 }), null);
  });

  it("lo que arma el selector lo acepta el validador del servidor", () => {
    const po = buildProductOptions(catalog, DOCENA_FUDO, docenaInfo)!;
    const chosen = selectionToOptions(po, { 11: 6, 12: 6, 13: 0 });
    const outcome = validateLineOptions(
      { productName: "Docena", productFudoId: DOCENA_FUDO, isDocena: true, docenaUnits: 12, options: apiOptions(chosen) },
      catalog,
    );
    assert.equal(outcome.ok, true);
    const promo = buildProductOptions(catalog, PROMO_FUDO, noDocena)!;
    const withExtra = validateLineOptions(
      { productName: "Promo", productFudoId: PROMO_FUDO, isDocena: false, docenaUnits: 12, options: apiOptions(selectionToOptions(promo, { 22: 1 })) },
      catalog,
    );
    assert.equal(withExtra.ok && withExtra.unitExtra, 1500);
  });
});

describe("zod de /api/client/orders: ítems con opciones", () => {
  it("acepta opciones con el formato del bot", () => {
    const r = orderItemSchema.safeParse({ productId: UUID, qty: 2, options: [{ option_id: 11, qty: 12 }] });
    assert.equal(r.success, true);
  });

  it("sin opciones sigue valiendo", () => {
    assert.equal(orderItemSchema.safeParse({ productId: UUID, qty: 1 }).success, true);
  });

  it("rechaza cantidades inválidas, ids no enteros y listas enormes", () => {
    assert.equal(orderItemSchema.safeParse({ productId: UUID, qty: 1, options: [{ option_id: 11, qty: 0 }] }).success, false);
    assert.equal(orderItemSchema.safeParse({ productId: UUID, qty: 1, options: [{ option_id: 1.5, qty: 1 }] }).success, false);
    const many = Array.from({ length: 41 }, (_, i) => ({ option_id: i + 1, qty: 1 }));
    assert.equal(orderItemSchema.safeParse({ productId: UUID, qty: 1, options: many }).success, false);
  });

  it("el zod no descarta las opciones (antes se perdían)", () => {
    const r = orderItemSchema.parse({ productId: UUID, qty: 1, options: [{ option_id: 11, qty: 12 }] });
    assert.deepEqual(r.options, [{ option_id: 11, qty: 12 }]);
  });
});
