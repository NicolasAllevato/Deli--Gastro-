import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import {
  heuristicDefaults, isPromoCategory, parsePromoSchedule, promoDescription, promoScheduleSchema, promoShownNow, scheduleAllowsNow,
  type PromoScheduleEntry,
} from "../src/lib/promos-schedule.ts";
import { promosForModel, promosForToday } from "../workers/whatsapp-bot/src/bot/greeting.ts";
import { settingsFromConfig } from "../workers/whatsapp-bot/src/bot/settings.ts";
import type { MenuItem } from "../workers/whatsapp-bot/src/repo/types.ts";

/** Hora de Argentina (UTC-3, sin horario de verano). 2026-11-16 es lunes. */
const ar = (day: number, hour: number, minute = 0) => new Date(Date.UTC(2026, 10, day, hour + 3, minute));
const LUNES = 16, VIERNES = 20, SABADO = 21;

const ID_A = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";

const entry = (over: Partial<PromoScheduleEntry> = {}): PromoScheduleEntry => ({ activa: true, dias: [], desde: null, hasta: null, portal: true, bot: true, ...over });

describe("regla única de promos de Fudo", () => {
  it("sin programación guardada usa la heurística por nombre, en los dos canales", () => {
    const lunes = { id: ID_A, name: "PROMO LUNES 2 MUZZAS" };
    for (const channel of ["portal", "bot"] as const) {
      assert.equal(promoShownNow(lunes, {}, channel, ar(LUNES, 12)), true);
      assert.equal(promoShownNow(lunes, {}, channel, ar(VIERNES, 12)), false);
      assert.equal(promoShownNow({ id: ID_A, name: "PROMO ALMUERZO" }, {}, channel, ar(LUNES, 17)), false);
      assert.equal(promoShownNow({ id: ID_A, name: "PROMO CENA" }, {}, channel, ar(LUNES, 17)), false);
      assert.equal(promoShownNow({ id: ID_A, name: "PROMO CENA" }, {}, channel, ar(LUNES, 19)), true);
      assert.equal(promoShownNow({ id: ID_A, name: "SEÑA EVENTO" }, {}, channel, ar(LUNES, 12)), false);
    }
  });

  it("con programación manda ella, aunque el nombre diga otra cosa", () => {
    const lunes = { id: ID_A, name: "PROMO LUNES 2 MUZZAS" };
    const viernes = { [ID_A]: entry({ dias: [5] }) };
    assert.equal(promoShownNow(lunes, viernes, "bot", ar(LUNES, 12)), false);
    assert.equal(promoShownNow(lunes, viernes, "bot", ar(VIERNES, 12)), true);
  });

  it("días: vacío = todos; si no, solo los marcados", () => {
    const todos = entry();
    assert.equal(scheduleAllowsNow(todos, ar(SABADO, 10)), true);
    assert.equal(scheduleAllowsNow(entry({ dias: [1, 2] }), ar(LUNES, 10)), true);
    assert.equal(scheduleAllowsNow(entry({ dias: [1, 2] }), ar(SABADO, 10)), false);
  });

  it("ventana horaria en hora de Buenos Aires: desde inclusive, hasta exclusive", () => {
    const e = entry({ desde: "12:00", hasta: "15:30" });
    assert.equal(scheduleAllowsNow(e, ar(LUNES, 11, 59)), false);
    assert.equal(scheduleAllowsNow(e, ar(LUNES, 12, 0)), true);
    assert.equal(scheduleAllowsNow(e, ar(LUNES, 15, 29)), true);
    assert.equal(scheduleAllowsNow(e, ar(LUNES, 15, 30)), false);
    assert.equal(scheduleAllowsNow(entry({ desde: "18:00" }), ar(LUNES, 17, 59)), false);
    assert.equal(scheduleAllowsNow(entry({ desde: "18:00" }), ar(LUNES, 23, 59)), true);
    assert.equal(scheduleAllowsNow(entry({ hasta: "16:00" }), ar(LUNES, 15, 59)), true);
    assert.equal(scheduleAllowsNow(entry({ hasta: "16:00" }), ar(LUNES, 16, 0)), false);
  });

  it("ventana que cruza la medianoche (20:00–01:00); la madrugada cuenta para el día en que arrancó", () => {
    const e = entry({ desde: "20:00", hasta: "01:00" });
    assert.equal(scheduleAllowsNow(e, ar(LUNES, 19, 59)), false);
    assert.equal(scheduleAllowsNow(e, ar(LUNES, 20, 0)), true);
    assert.equal(scheduleAllowsNow(e, ar(LUNES, 23, 30)), true);
    assert.equal(scheduleAllowsNow(e, ar(LUNES + 1, 0, 30)), true);
    assert.equal(scheduleAllowsNow(e, ar(LUNES + 1, 1, 0)), false);
    assert.equal(scheduleAllowsNow(e, ar(LUNES + 1, 12, 0)), false);

    const viernes = entry({ dias: [5], desde: "20:00", hasta: "01:00" });
    assert.equal(scheduleAllowsNow(viernes, ar(VIERNES, 22)), true);
    assert.equal(scheduleAllowsNow(viernes, ar(SABADO, 0, 30)), true, "00:30 del sábado sigue siendo la noche del viernes");
    assert.equal(scheduleAllowsNow(viernes, ar(SABADO, 22)), false);
    assert.equal(scheduleAllowsNow(viernes, ar(VIERNES, 0, 30)), false, "00:30 del viernes es la noche del jueves");
  });

  it("canal: portal y bot se apagan por separado", () => {
    const p = { id: ID_A, name: "PROMO X" };
    const soloPortal = { [ID_A]: entry({ bot: false }) };
    const soloBot = { [ID_A]: entry({ portal: false }) };
    assert.equal(promoShownNow(p, soloPortal, "portal", ar(LUNES, 12)), true);
    assert.equal(promoShownNow(p, soloPortal, "bot", ar(LUNES, 12)), false);
    assert.equal(promoShownNow(p, soloBot, "portal", ar(LUNES, 12)), false);
    assert.equal(promoShownNow(p, soloBot, "bot", ar(LUNES, 12)), true);
  });

  it("promo inactiva: no se muestra en ningún canal", () => {
    const p = { id: ID_A, name: "PROMO X" };
    const off = { [ID_A]: entry({ activa: false }) };
    assert.equal(promoShownNow(p, off, "portal", ar(LUNES, 12)), false);
    assert.equal(promoShownNow(p, off, "bot", ar(LUNES, 12)), false);
  });

  it("la heurística precarga días y ventana desde el nombre", () => {
    assert.deepEqual(heuristicDefaults("Promo Lunes a Jueves"), entry({ dias: [1, 2, 3, 4] }));
    assert.equal(heuristicDefaults("PROMO ALMUERZO").hasta, "16:00");
    assert.equal(heuristicDefaults("PROMO CENA").desde, "18:00");
    assert.equal(heuristicDefaults("SEÑA EVENTO").activa, false);
  });

  it("categoría Promos sin tildes ni mayúsculas", () => {
    assert.ok(isPromoCategory("Promos") && isPromoCategory(" PROMO "));
    assert.ok(!isPromoCategory("Pizzas") && !isPromoCategory(null));
  });

  it("descripción programada gana a la del producto", () => {
    const s = { [ID_A]: entry({ descripcion: "  Solo hoy  " }) };
    assert.equal(promoDescription(ID_A, "De Fudo", s), "Solo hoy");
    assert.equal(promoDescription(ID_B, "De Fudo", s), "De Fudo");
    assert.equal(promoDescription(ID_B, null, s), null);
  });
});

describe("parseo de la programación guardada", () => {
  it("tolera basura: devuelve vacío", () => {
    for (const raw of [null, undefined, 5, "no json", "[]", [], [1, 2]]) assert.deepEqual(parsePromoSchedule(raw), {});
  });

  it("descarta solo las entradas inválidas y acepta JSON como texto", () => {
    const raw = {
      [ID_A]: entry({ dias: [1] }),
      [ID_B]: { activa: "si", dias: [9] },
      "no-uuid": entry(),
      "33333333-3333-4333-8333-333333333333": entry({ desde: "25:00" }),
    };
    assert.deepEqual(Object.keys(parsePromoSchedule(raw)), [ID_A]);
    assert.deepEqual(Object.keys(parsePromoSchedule(JSON.stringify(raw))), [ID_A]);
  });

  it("el esquema estricto (PATCH) rechaza lo inválido", () => {
    assert.ok(promoScheduleSchema.safeParse({ [ID_A]: entry() }).success);
    assert.ok(!promoScheduleSchema.safeParse({ [ID_A]: entry({ desde: "9:00" }) }).success);
    assert.ok(!promoScheduleSchema.safeParse({ [ID_A]: entry({ descripcion: "x".repeat(161) }) }).success);
    assert.ok(!promoScheduleSchema.safeParse({ nope: entry() }).success);
  });
});

describe("bot: promosForToday con programación", () => {
  const item = (id: string, name: string, description: string | null = null, category = "Promos"): MenuItem => ({ id, name, description, price: 10000, category });
  const MENU = [item(ID_A, "PROMO LUNES"), item(ID_B, "PROMO CLÁSICA", "Descripción de Fudo")];

  it("sin programación: igual que antes", () => {
    assert.deepEqual(promosForToday(MENU, ar(LUNES, 12)).map((p) => p.id), [ID_A, ID_B]);
    assert.deepEqual(promosForToday(MENU, ar(VIERNES, 12)).map((p) => p.id), [ID_B]);
  });

  it("filtra por el canal bot y respeta el orden", () => {
    const s = { [ID_B]: entry({ bot: false }), [ID_A]: entry({ dias: [5] }) };
    assert.deepEqual(promosForToday(MENU, ar(LUNES, 12), s).map((p) => p.id), []);
    assert.deepEqual(promosForToday(MENU, ar(VIERNES, 12), s).map((p) => p.id), [ID_A]);
  });

  it("la descripción programada reemplaza a la de Fudo en lo que ve el modelo", () => {
    const s = { [ID_B]: entry({ descripcion: "2 pizzas + bebida" }) };
    assert.deepEqual(promosForModel(MENU, s).map((p) => p.description), [null, "2 pizzas + bebida"]);
    assert.deepEqual(promosForModel(MENU).map((p) => p.description), [null, "Descripción de Fudo"]);
  });

  it("settingsFromConfig lee promos_programacion y tolera su ausencia o un valor roto", () => {
    assert.deepEqual(settingsFromConfig({}).promoSchedule, {});
    assert.deepEqual(settingsFromConfig({ promos_programacion: "roto" }).promoSchedule, {});
    assert.deepEqual(Object.keys(settingsFromConfig({ promos_programacion: { [ID_A]: entry() } }).promoSchedule), [ID_A]);
  });
});
