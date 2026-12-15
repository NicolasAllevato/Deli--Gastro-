import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createDemoDb, setConfig, type DemoDb } from "./helpers/demo-db.ts";

const { priceOrder, prepareDeliveryOrder, PROMO_UNAVAILABLE } = await import("../src/lib/orders-create.ts");
const { SAMPLE_ADDRESSES } = await import("../src/lib/restaurant.ts");

const CASA = SAMPLE_ADDRESSES[0]!;
// Hora de Buenos Aires: noviembre 2026, el 16 es lunes y el 20 viernes.
const ar = (day: number, hour: number) => new Date(Date.UTC(2026, 10, day, hour + 3, 0));
const LUNES = 16, VIERNES = 20;

interface PromoSetup {
  demo: DemoDb;
  promoId: string;
  burgerId: string;
}

/** Una promo en la categoría «Promos», con o sin programación guardada. */
function withPromo(name: string, schedule?: Record<string, unknown>): PromoSetup {
  const promoId = crypto.randomUUID();
  const demo = createDemoDb((store) => {
    const categoryId = crypto.randomUUID();
    store.categories.push({ ...store.categories[0]!, id: categoryId, name: "Promos", points_per_100: null });
    const burger = store.products.find((p) => p.name === "Hamburguesa Clásica")!;
    store.products.push({ ...burger, id: promoId, name, category_id: categoryId, fudo_id: null, price: 12000 });
    if (schedule) setConfig(store, "promos_programacion", { [promoId]: schedule });
  });
  const burgerId = String(demo.store.products.find((p) => p.name === "Hamburguesa Clásica")!.id);
  return { demo, promoId, burgerId };
}

describe("promos con día y horario en priceOrder", () => {
  it("acepta la promo en su día y la rechaza con 409 y code propio fuera de él", async () => {
    const { demo, promoId } = withPromo("PROMO LUNES 2 MUZZAS", { activa: true, dias: [1], desde: null, hasta: null, portal: true, bot: true });
    const lunes = await priceOrder(demo.db, [{ productId: promoId, qty: 1 }], CASA, { at: ar(LUNES, 12) });
    assert.ok(lunes.ok);
    const viernes = await priceOrder(demo.db, [{ productId: promoId, qty: 1 }], CASA, { at: ar(VIERNES, 12) });
    assert.ok(!viernes.ok);
    assert.equal(viernes.status, 409);
    assert.equal(viernes.code, PROMO_UNAVAILABLE);
    assert.match(viernes.message, /PROMO LUNES 2 MUZZAS/);
  });

  it("respeta la programación guardada: ventana horaria y canal", async () => {
    const { demo, promoId } = withPromo("Combo", { activa: true, dias: [], desde: "20:00", hasta: "23:00", portal: true, bot: false });
    const items = [{ productId: promoId, qty: 1 }];
    assert.ok(!(await priceOrder(demo.db, items, CASA, { at: ar(LUNES, 12) })).ok);
    assert.ok((await priceOrder(demo.db, items, CASA, { at: ar(LUNES, 21) })).ok);
    const bot = await priceOrder(demo.db, items, CASA, { at: ar(LUNES, 21), channel: "bot" });
    assert.ok(!bot.ok);
    assert.equal(bot.code, PROMO_UNAVAILABLE);
  });

  it("sin programación guardada se puede pedir aunque el nombre sugiera otra cosa", async () => {
    for (const name of ["PROMO LUNES", "SEÑA EVENTO", "Adicional de queso", "PROMO CENA"]) {
      const { demo, promoId } = withPromo(name);
      const r = await priceOrder(demo.db, [{ productId: promoId, qty: 1 }], CASA, { at: ar(VIERNES, 12) });
      assert.ok(r.ok, name);
    }
  });

  it("un producto que no es promo no se mira", async () => {
    const { demo, burgerId } = withPromo("PROMO LUNES", { activa: true, dias: [1], desde: null, hasta: null, portal: true, bot: true });
    assert.ok((await priceOrder(demo.db, [{ productId: burgerId, qty: 1 }], CASA, { at: ar(VIERNES, 12) })).ok);
  });
});

describe("promos en prepareDeliveryOrder", () => {
  const input = (setup: PromoSetup, extra: Record<string, unknown>) => ({
    clientId: String(setup.demo.store.clients[0]!.id),
    items: [{ productId: setup.promoId, qty: 1 }],
    address: CASA,
    paymentMethod: "Efectivo" as const,
    channel: "web" as const,
    actor: "cliente",
    ...extra,
  });

  it("un pedido programado se valida contra la hora programada, no contra la actual", async () => {
    const setup = withPromo("PROMO LUNES", { activa: true, dias: [1], desde: null, hasta: null, portal: true, bot: true });
    const viernes = await prepareDeliveryOrder(setup.demo.db, input(setup, { scheduledFor: ar(VIERNES, 21).toISOString() }));
    assert.ok(!viernes.ok);
    assert.equal(viernes.status, 409);
    assert.equal(viernes.code, PROMO_UNAVAILABLE);
    const lunes = await prepareDeliveryOrder(setup.demo.db, input(setup, { scheduledFor: ar(LUNES, 21).toISOString() }));
    assert.ok(lunes.ok);
  });
});

describe("total esperado", () => {
  it("si el precio cambió responde 409 total_changed con el total nuevo", async () => {
    const setup = withPromo("PROMO LUNES", { activa: true, dias: [1], desde: null, hasta: null, portal: true, bot: true });
    const base = {
      clientId: String(setup.demo.store.clients[0]!.id),
      items: [{ productId: setup.burgerId, qty: 1 }],
      address: CASA,
      paymentMethod: "Efectivo" as const,
      channel: "web" as const,
      actor: "cliente",
    };
    const changed = await prepareDeliveryOrder(setup.demo.db, { ...base, expectedTotal: 5000 });
    assert.ok(!changed.ok);
    assert.equal(changed.status, 409);
    assert.equal(changed.code, "total_changed");
    assert.equal(changed.total, 8500 + 600);
    assert.ok((await prepareDeliveryOrder(setup.demo.db, { ...base, expectedTotal: 8500 + 600 })).ok);
  });
});
