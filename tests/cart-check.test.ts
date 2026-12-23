/** Revisión del carrito guardado contra el catálogo de hoy: producto que no está, opción que cambió, precio nuevo. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { checkCartLines, type CheckProduct } from "../src/lib/cart-check.ts";
import { buildModifierCatalog, EMPTY_CATALOG } from "../src/lib/order-options.ts";

const products: CheckProduct[] = [
  { id: "a", name: "Pizza", price: 1000, fudo_id: 1, is_active: true, show_in_portal: true },
  { id: "off", name: "Viejo", price: 500, fudo_id: 2, is_active: false, show_in_portal: true },
  { id: "hidden", name: "Oculto", price: 500, fudo_id: 3, is_active: true, show_in_portal: false },
  { id: "promo", name: "Promo", price: 3000, fudo_id: 50, is_active: true, show_in_portal: true },
];
const catalog = buildModifierCatalog({
  groups: [{ fudo_id: 9, name: "Bebida", min_qty: 1, max_qty: 1 }],
  options: [{ fudo_id: 90, group_fudo_id: 9, product_fudo_id: 300, name: "Pepsi", price_cents: 0, position: 0, is_active: true }],
  productGroups: [{ product_fudo_id: 50, group_fudo_id: 9 }],
});

describe("checkCartLines", () => {
  it("producto que sigue: devuelve el precio de hoy", () => {
    assert.deepEqual(checkCartLines([{ productId: "a" }], products, EMPTY_CATALOG, null), [{ ok: true, price: 1000 }]);
  });

  it("producto inexistente, inactivo u oculto: ya no está disponible", () => {
    const out = checkCartLines([{ productId: "zz" }, { productId: "off" }, { productId: "hidden" }], products, EMPTY_CATALOG, null);
    assert.ok(out.every((r) => !r.ok && r.kind === "gone"));
    assert.match((out[1] as { message: string }).message, /Viejo ya no está disponible/);
  });

  it("opción que dejó de existir: avisa por opciones, sin bloquear las otras líneas", () => {
    const out = checkCartLines([{ productId: "promo", options: [{ option_id: 999, qty: 1 }] }, { productId: "a" }, { productId: "promo", options: [{ option_id: 90, qty: 1 }] }], products, catalog, null);
    assert.equal(out[0]!.ok, false);
    assert.equal((out[0] as { kind: string }).kind, "options");
    assert.deepEqual(out[1], { ok: true, price: 1000 });
    assert.deepEqual(out[2], { ok: true, price: 3000 });
  });

  it("la docena oculta del portal sigue valiendo si está activa", () => {
    const docena: CheckProduct = { id: "d", name: "Docena", price: 9000, fudo_id: 212, is_active: true, show_in_portal: false };
    const out = checkCartLines([{ productId: "d" }], [docena], EMPTY_CATALOG, { docenaFudoId: 212, docenaUnits: 12 });
    assert.equal(out[0]!.ok, false);
    assert.equal((out[0] as { kind: string }).kind, "options");
  });

  it("promo programada fuera de su día u horario: avisa sin bloquear (se puede programar para cuando vale)", () => {
    const monday = new Date("2026-12-21T15:00:00.000Z");
    const entry = { activa: true, dias: [2], desde: null, hasta: null, portal: true, bot: true };
    const window = { schedule: { promo: entry }, now: monday, categoryName: new Map<string, string>() };
    const [out] = checkCartLines([{ productId: "promo", options: [{ option_id: 90, qty: 1 }] }], products, catalog, null, window);
    assert.equal(out!.ok, true);
    assert.match((out as { warning?: string }).warning ?? "", /Promo no está disponible en este día u horario\. Programá el pedido/);
    const tuesday = new Date("2026-12-22T15:00:00.000Z");
    const [ok] = checkCartLines([{ productId: "promo", options: [{ option_id: 90, qty: 1 }] }], products, catalog, null, { ...window, now: tuesday });
    assert.deepEqual(ok, { ok: true, price: 3000 });
  });
});
