/** Días de apertura: isOpenNow con días, helpers en español, validación de /api/config y propagación al bot. */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import "./helpers/alias.ts";
import { describeOpenDays, describeSchedule, isOpenDayToday, isOpenNow, parseOpenDays } from "../src/lib/agent/hours.ts";
import { openDaysSchema } from "../src/lib/local-config.ts";
import { settingsFromConfig, openNow } from "../workers/whatsapp-bot/src/bot/settings.ts";
import { buildResponderPrompt } from "../workers/whatsapp-bot/src/bot/prompts.ts";
import { renderGreeting } from "../workers/whatsapp-bot/src/bot/greeting.ts";

const TUE_SUN = [0, 2, 3, 4, 5, 6];
// 2026-11-30 es lunes; hora Argentina = UTC-3.
const at = (iso: string) => new Date(`${iso}-03:00`);
const MONDAY_NOON = at("2026-11-30T13:00:00");
const TUESDAY_NOON = at("2026-12-01T13:00:00");

describe("isOpenNow con días", () => {
  it("lunes cerrado aunque esté en horario; martes abierto", () => {
    assert.equal(isOpenNow("12:00", "23:30", MONDAY_NOON, undefined, TUE_SUN), false);
    assert.equal(isOpenNow("12:00", "23:30", TUESDAY_NOON, undefined, TUE_SUN), true);
    assert.equal(isOpenNow("12:00", "23:30", at("2026-12-01T23:45:00"), undefined, TUE_SUN), false);
  });
  it("sin días se comporta como antes", () => {
    assert.equal(isOpenNow("12:00", "23:30", MONDAY_NOON), true);
  });
  it("horario que cruza medianoche: la madrugada pertenece al día anterior", () => {
    const days = [0, 1, 2, 3, 4]; // domingo a jueves
    assert.equal(isOpenNow("18:00", "02:00", at("2026-12-04T01:00:00"), undefined, days), true); // viernes 01:00 = noche del jueves
    assert.equal(isOpenNow("18:00", "02:00", at("2026-12-05T01:00:00"), undefined, days), false); // sábado 01:00 = noche del viernes
    assert.equal(isOpenNow("18:00", "02:00", at("2026-12-04T20:00:00"), undefined, days), false); // viernes 20:00
    assert.equal(isOpenNow("18:00", "02:00", at("2026-12-03T20:00:00"), undefined, days), true); // jueves 20:00
  });
  it("isOpenDayToday", () => {
    assert.equal(isOpenDayToday(TUE_SUN, MONDAY_NOON), false);
    assert.equal(isOpenDayToday(TUE_SUN, TUESDAY_NOON), true);
  });
});

describe("parseOpenDays / describeOpenDays", () => {
  it("falta o inválido => todos los días", () => {
    for (const bad of [undefined, null, "x", [], [7], [1.5], ["1"], "[]", {}]) {
      assert.deepEqual(parseOpenDays(bad), [0, 1, 2, 3, 4, 5, 6]);
    }
  });
  it("acepta array o JSON, ordena y deduplica", () => {
    assert.deepEqual(parseOpenDays("[3,1,1]"), [1, 3]);
    assert.deepEqual(parseOpenDays([0, 2]), [0, 2]);
  });
  it("describe en español", () => {
    assert.equal(describeOpenDays([2, 3, 4, 5, 6, 0]), "Martes a domingos");
    assert.equal(describeOpenDays([0, 1, 2, 3, 4, 5, 6]), "Todos los días");
    assert.equal(describeOpenDays([1, 2, 3, 4, 5]), "Lunes a viernes");
    assert.equal(describeOpenDays([1, 3, 5]), "Lunes, miércoles y viernes");
    assert.equal(describeOpenDays([6, 0, 1]), "Sábado a lunes");
    assert.equal(describeOpenDays([2]), "Martes");
    assert.equal(describeOpenDays([6, 0]), "Sábado y domingo");
    assert.equal(describeSchedule({ open: "12:00", close: "23:30", days: TUE_SUN }), "Martes a domingos de 12:00 a 23:30");
  });
});

describe("validación de dias_abierto", () => {
  it("enteros 0-6 únicos, al menos uno", () => {
    assert.equal(openDaysSchema.safeParse(TUE_SUN).success, true);
    assert.equal(openDaysSchema.safeParse([]).success, false);
    assert.equal(openDaysSchema.safeParse([7]).success, false);
    assert.equal(openDaysSchema.safeParse([1, 1]).success, false);
    assert.equal(openDaysSchema.safeParse([1.5]).success, false);
    assert.equal(openDaysSchema.safeParse("1").success, false);
  });
});

describe("bot con días", () => {
  const config = { horario_apertura: "12:00", horario_cierre: "23:30", dias_abierto: TUE_SUN, agente_nombre: "Gambe" };
  it("settingsFromConfig lee los días (todos si faltan)", () => {
    assert.deepEqual(settingsFromConfig(config).hours, { open: "12:00", close: "23:30", days: TUE_SUN });
    assert.deepEqual(settingsFromConfig({}).hours.days, [0, 1, 2, 3, 4, 5, 6]);
  });
  it("openNow cierra los lunes", () => {
    const settings = settingsFromConfig(config);
    assert.equal(openNow(settings, MONDAY_NOON), false);
    assert.equal(openNow(settings, TUESDAY_NOON), true);
  });
  it("el saludo y el prompt dicen los días", () => {
    const settings = settingsFromConfig(config);
    assert.match(renderGreeting(settings, null, [], MONDAY_NOON), /martes a domingos de 12:00 a 23:30/);
    assert.match(buildResponderPrompt(settings, "consulta_local", null, false), /martes a domingos de 12:00 a 23:30/);
  });
});
