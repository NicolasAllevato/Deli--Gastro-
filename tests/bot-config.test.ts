import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { botConfigFields, readBotSettings } from "../src/lib/agent/bot-config.ts";

const schema = z.object(botConfigFields).strict();

describe("claves del bot en /api/config", () => {
  it("acepta los valores actuales de producción", () => {
    const ok = schema.safeParse({
      bot_orders_enabled: true,
      bot_orders_allowlist: ["*"],
      bot_max_units: 100,
      bot_max_total: 300000,
      bot_max_active_orders: 1,
      bot_modo_entrenamiento: true,
    });
    assert.equal(ok.success, true);
  });

  it("acepta una lista de teléfonos con solo dígitos", () => {
    assert.equal(schema.safeParse({ bot_orders_allowlist: ["5491130848283", "541155556666"] }).success, true);
  });

  it("rechaza teléfonos con símbolos, lista vacía y mezclas con *", () => {
    assert.equal(schema.safeParse({ bot_orders_allowlist: ["+54 11 3084"] }).success, false);
    assert.equal(schema.safeParse({ bot_orders_allowlist: [] }).success, false);
    assert.equal(schema.safeParse({ bot_orders_allowlist: ["*", "5491130848283"] }).success, false);
    assert.equal(schema.safeParse({ bot_orders_allowlist: "*" }).success, false);
  });

  it("rechaza topes inválidos y tipos incorrectos", () => {
    assert.equal(schema.safeParse({ bot_max_units: 0 }).success, false);
    assert.equal(schema.safeParse({ bot_max_total: -5 }).success, false);
    assert.equal(schema.safeParse({ bot_max_active_orders: 1.5 }).success, false);
    assert.equal(schema.safeParse({ bot_orders_enabled: "true" }).success, false);
  });
});

describe("readBotSettings", () => {
  it("usa los defaults del servidor y 'todos' si no hay lista", () => {
    assert.deepEqual(readBotSettings({}), {
      enabled: false, who: "all", phones: [], maxUnits: 12, maxTotal: 80000, maxActive: 1, trainingMode: false,
    });
  });

  it("lee ['*'] como todos y una lista como solo esos números", () => {
    assert.equal(readBotSettings({ bot_orders_allowlist: ["*"] }).who, "all");
    const s = readBotSettings({ bot_orders_allowlist: ["+54 9 11 1234"], bot_orders_enabled: true });
    assert.equal(s.who, "list");
    assert.deepEqual(s.phones, ["54911" + "1234"]);
    assert.equal(s.enabled, true);
  });
});
