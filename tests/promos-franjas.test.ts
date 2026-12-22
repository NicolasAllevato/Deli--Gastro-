import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createDemoDb, setConfig } from "./helpers/demo-db.ts";
import {
  isEveryDayPromo, isFudoPromo, parsePromoSlots, promoScheduleFromConfig, promoScheduleSchema, promoShownNow, promoSlotsSchema, slotsWithoutHours, toggleSlot,
  type PromoScheduleEntry,
} from "../src/lib/promos-schedule.ts";
import { MAX_PROMOS, MAX_PROMOS_LIST, promosForToday, promosToOffer } from "../workers/whatsapp-bot/src/bot/greeting.ts";
import { settingsFromConfig } from "../workers/whatsapp-bot/src/bot/settings.ts";
import type { MenuItem } from "../workers/whatsapp-bot/src/repo/types.ts";

const { priceOrder, PROMO_UNAVAILABLE } = await import("../src/lib/orders-create.ts");
const { SAMPLE_ADDRESSES } = await import("../src/lib/restaurant.ts");

/** Hora de Argentina; el 17/11/2026 es martes. */
const ar = (hour: number, minute = 0) => new Date(Date.UTC(2026, 10, 17, hour + 3, minute));
const ID = "11111111-1111-4111-8111-111111111111";
const promo = { id: ID, name: "Promo 2 medialunas + infusión" };
const entry = (over: Partial<PromoScheduleEntry> = {}): PromoScheduleEntry => ({ activa: true, dias: [], desde: null, hasta: null, portal: true, bot: true, ...over });
const SLOTS = { desayuno: { desde: "08:00", hasta: "12:00" }, merienda: { desde: "16:00", hasta: "20:00" } };
const config = (franjas: PromoScheduleEntry["franjas"], slots: unknown = SLOTS, over: Partial<PromoScheduleEntry> = {}) => ({
  promos_programacion: { [ID]: entry({ franjas, ...over }) },
  promos_franjas: slots,
});
const shown = (c: Record<string, unknown>, at: Date) => promoShownNow(promo, promoScheduleFromConfig(c), "bot", at);

describe("franjas de desayuno y merienda", () => {
  it("con las dos franjas vale en ambas y no en el medio", () => {
    const c = config(["desayuno", "merienda"]);
    assert.deepEqual([[7, 59], [8, 0], [12, 0], [15, 59], [16, 0], [19, 59], [20, 0]].map(([h, m]) => shown(c, ar(h!, m))), [false, true, false, false, true, true, false]);
  });

  it("con una sola franja no vale en la otra, y los días siguen contando", () => {
    assert.equal(shown(config(["merienda"]), ar(9)), false);
    assert.equal(shown(config(["merienda"]), ar(17)), true);
    assert.equal(shown(config(["merienda"], SLOTS, { dias: [1] }), ar(17)), false);
  });

  it("la franja manda sobre desde/hasta, y sin horario cargado la promo no se muestra", () => {
    assert.equal(shown(config(["merienda"], SLOTS, { desde: "09:00", hasta: "10:00" }), ar(17)), true);
    assert.equal(shown(config(["merienda"], null), ar(17)), false);
    assert.deepEqual(slotsWithoutHours(promoScheduleFromConfig(config(["merienda"])), { desayuno: null, merienda: null }), ["merienda"]);
  });

  it("franjas vacías: se comporta como antes", () => {
    assert.equal(shown(config([]), ar(14)), true);
    assert.equal(isEveryDayPromo(promo, promoScheduleFromConfig(config([])), "bot"), true);
    assert.equal(isEveryDayPromo(promo, promoScheduleFromConfig(config(["merienda"])), "bot"), false);
  });

  it("tildar y destildar una promo conserva el resto de su programación y no toca a las demás", () => {
    const otra = { "22222222-2222-4222-8222-222222222222": entry() };
    const una = toggleSlot({ ...otra, [ID]: entry({ dias: [2], descripcion: "x" }) }, promo, "merienda");
    assert.deepEqual(una[ID], { ...entry({ dias: [2], descripcion: "x" }), franjas: ["merienda"] });
    assert.deepEqual(toggleSlot(una, promo, "desayuno")[ID]!.franjas, ["desayuno", "merienda"]);
    assert.deepEqual(toggleSlot(una, promo, "merienda")[ID]!.franjas, []);
    assert.deepEqual(una["22222222-2222-4222-8222-222222222222"], entry());
    assert.deepEqual(toggleSlot({}, { id: ID, name: "Promo Lunes" }, "merienda")[ID], entry({ dias: [1], franjas: ["merienda"] }));
  });

  it("un horario roto no afecta al otro, y al guardar se exige completo", () => {
    assert.deepEqual(parsePromoSlots({ desayuno: { desde: "8", hasta: "12:00" }, merienda: SLOTS.merienda }), { desayuno: null, merienda: SLOTS.merienda });
    assert.deepEqual(parsePromoSlots("roto"), { desayuno: null, merienda: null });
    assert.equal(promoSlotsSchema.safeParse({ desayuno: null, merienda: { desde: "16:00", hasta: "" } }).success, false);
    assert.equal(promoSlotsSchema.safeParse({ desayuno: null, merienda: { desde: "16:00", hasta: "16:00" } }).success, false);
    assert.equal(promoScheduleSchema.safeParse({ [ID]: { ...entry(), franjas: ["cena"] } }).success, false);
  });
});

describe("promos de Cafetería", () => {
  const item = (name: string, category: string, id: string = crypto.randomUUID()): MenuItem => ({ id, name, category, description: null, price: 5500 });

  it("se reconocen por empezar con «Promo»; un adicional no es una promo", () => {
    assert.equal(isFudoPromo({ name: "Promo tostadas+ccl", category: "Cafetería" }), true);
    assert.equal(isFudoPromo({ name: "Bombazo al ángulo", category: "Promos" }), true);
    assert.equal(isFudoPromo({ name: "Jugo De Naranja (Adicional Promo)", category: "Cafetería" }), false);
    assert.equal(isFudoPromo({ name: "Café Doble", category: null }), false);
  });

  it("el bot las ofrece en su franja y no fuera de ella", () => {
    const settings = settingsFromConfig({ ...config(["merienda"]), horario_apertura: "08:00", horario_cierre: "23:30" });
    const menu = [item(promo.name, "Cafetería", ID), item("Café Doble", "Cafetería")];
    assert.deepEqual(promosToOffer(menu, settings, ar(17)).map((p) => p.id), [ID]);
    assert.deepEqual(promosToOffer(menu, settings, ar(14)), []);
  });

  it("el saludo muestra 5, con las de la categoría Promos primero; la lista completa trae todas", () => {
    const menu = [item("Promo A", "Cafetería"), ...Array.from({ length: 6 }, (_, i) => item(`Combo ${i}`, "Promos"))];
    const saludo = promosForToday(menu, ar(17));
    assert.equal(saludo.length, MAX_PROMOS);
    assert.ok(saludo.every((p) => p.category === "Promos"));
    assert.equal(promosForToday(menu, ar(17), {}, MAX_PROMOS_LIST).length, 7);
  });

  it("el servidor rechaza el pedido fuera de la franja", async () => {
    const demo = createDemoDb((store) => {
      const categoryId = crypto.randomUUID();
      store.categories.push({ ...store.categories[0]!, id: categoryId, name: "Cafetería", points_per_100: null });
      store.products.push({ ...store.products.find((p) => p.name === "Hamburguesa Clásica")!, id: ID, name: promo.name, category_id: categoryId, fudo_id: null, price: 5500 });
      for (const [key, value] of Object.entries(config(["merienda"]))) setConfig(store, key, value);
    });
    const order = (at: Date) => priceOrder(demo.db, [{ productId: ID, qty: 3 }], SAMPLE_ADDRESSES[0]!, { at, channel: "bot" });
    assert.ok((await order(ar(17))).ok);
    const fuera = await order(ar(14));
    assert.ok(!fuera.ok);
    assert.equal(fuera.code, PROMO_UNAVAILABLE);
  });
});
