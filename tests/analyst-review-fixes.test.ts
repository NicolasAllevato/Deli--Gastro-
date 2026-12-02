import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Budget, TimeoutError, withBudget } from "../src/lib/analyst/budget.ts";
import { TtlCache } from "../src/lib/analyst/cache.ts";
import { addUsage, checkDailyCap } from "../src/lib/analyst/dailyCap.ts";
import { scrubText } from "../src/lib/analyst/pii.ts";
import { analystSettingsFrom } from "../src/lib/analyst/settings.ts";
import { SPECIALISTS } from "../src/lib/analyst/specialists.ts";
import type { AnalystSource } from "../src/lib/analyst/types.ts";

describe("montos y telefonos", () => {
  it("no redacta montos grandes, con $ ni con separador de miles o decimales", () => {
    for (const t of ["Facturaste $10.250.000 este mes", "total 10.250.000 pesos", "$ 12.500.000", "1.234.567,89 de ticket", "ingresos 10,250,000", "ids 12345678"]) {
      assert.equal(scrubText(t), t, t);
    }
  });

  it("redacta telefonos argentinos reales", () => {
    for (const phone of ["+54 9 11 5555-1234", "11-5555-1234", "(011) 4555-1234", "15 5555 1234", "5491155551234", "+5491155551234", "11 5555 1234", "011.4555.1234"]) {
      const out = scrubText(`Llamar al ${phone} hoy`);
      assert.doesNotMatch(out, /5555|4555/, phone);
      assert.match(out, /\[dato personal\]/, phone);
    }
  });
});

describe("tope diario, plazo e insights", () => {
  it("acumula el gasto del dia, bloquea al llegar al tope y se reinicia al dia siguiente", async () => {
    let stored: unknown = null;
    const store = { read: async () => stored, write: async (v: unknown) => { stored = v; } };
    const day1 = new Date("2026-10-11T15:00:00.000Z");
    assert.equal((await checkDailyCap(store, 1, day1)).allowed, true);
    await addUsage(store, 0.6, day1);
    await addUsage(store, 0.5, day1);
    const capped = await checkDailyCap(store, 1, day1);
    assert.deepEqual([capped.allowed, capped.usedUsd], [false, 1.1]);
    assert.equal((await checkDailyCap(store, 1, new Date("2026-10-12T15:00:00.000Z"))).allowed, true);
    assert.equal(analystSettingsFrom({}).dailyCapUsd, 1);
    assert.equal(analystSettingsFrom({ analista_tope_diario_usd: 2.5 }).dailyCapUsd, 2.5);
  });

  it("withBudget corta a un especialista vencido antes de otra llamada al modelo", async () => {
    let calls = 0;
    const llm = withBudget(
      { chat: async () => { calls += 1; return { message: { role: "assistant" as const, content: "ok" }, tokens: 1 }; } },
      new Budget(1_000),
      { at: 1_000, clock: () => 2_000 },
    );
    await assert.rejects(llm.chat([], []), TimeoutError);
    assert.equal(calls, 0);
  });

  it("el hallazgo de los insights sobrevive al filtro de datos personales", async () => {
    const source = {
      now: new Date("2026-10-11T15:00:00.000Z"),
      executive: async () => ({ orders: [], zones: [], reviews: [], truncated: false }),
      config: async () => ({}),
    } as unknown as AnalystSource;
    const tool = SPECIALISTS.delivery.tools({ source, cache: new TtlCache(), cacheMs: 0 }).find((t) => t.name === "get_zone_performance")!;
    const res = (await tool.run(tool.validate({ range: "last_7_days" }))) as { insights: Array<{ hallazgo: string }> };
    assert.ok(res.insights.length > 0 && res.insights.every((i) => typeof i.hallazgo === "string" && i.hallazgo.length > 0));
  });
});
