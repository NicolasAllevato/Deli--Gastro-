import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { argentinaClock, promoAvailability, promoShownNow, sameAvailability, type PromoSchedule, type SiteAvailability } from "../src/lib/promos-schedule.ts";

const { promotionsSchema } = await import("../src/lib/gambeta/schemas.ts");
const { planPublish } = await import("../src/lib/gambeta/publish-plan.ts");

const ID = "11111111-1111-4111-8111-111111111111";
const entry = (over: Partial<PromoSchedule[string]>): PromoSchedule[string] => ({ activa: true, dias: [], desde: null, hasta: null, portal: true, bot: true, ...over });

/** Lo que dice el contrato del sitio, leído al pie de la letra (hora de Buenos Aires, `to` exclusivo). */
function allowsNow(av: SiteAvailability | null, now: Date): boolean {
  if (av === null) return true;
  if (!av.enabled) return false;
  const { weekday, hour, minute } = argentinaClock(now);
  if (av.windows.length === 0) return av.days.length === 0 || av.days.includes(weekday);
  const m = hour * 60 + minute;
  const t = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  // El contrato admite to < from (cruza la medianoche) y la madrugada cuenta como el día en que empezó la ventana.
  return av.windows.some((w) => {
    const from = w.from === null ? null : t(w.from);
    const to = w.to === null ? null : t(w.to);
    if (from !== null && to !== null && to < from) {
      if (m >= from) return av.days.length === 0 || av.days.includes(weekday);
      return m < to && (av.days.length === 0 || av.days.includes((weekday + 6) % 7));
    }
    return (from === null || m >= from) && (to === null || m < to) && (av.days.length === 0 || av.days.includes(weekday));
  });
}

const CASES: Array<{ name: string; product: string; schedule: PromoSchedule }> = [
  { name: "sin entrada y sin pistas: siempre", product: "Promo Bombazo", schedule: {} },
  { name: "heurística: días del nombre", product: "Promo Lunes a jueves 2x1", schedule: {} },
  { name: "heurística: fin de semana", product: "Promo Finde", schedule: {} },
  { name: "heurística: ALMUERZO", product: "Promo ALMUERZO ejecutivo", schedule: {} },
  { name: "heurística: CENA", product: "Promo CENA para dos", schedule: {} },
  { name: "heurística: martes ALMUERZO", product: "Promo Martes ALMUERZO", schedule: {} },
  { name: "heurística: seña", product: "Promo Seña evento", schedule: {} },
  { name: "heurística: almuerzo y cena a la vez", product: "Promo almuerzo cena", schedule: {} },
  { name: "entrada inactiva", product: "Promo X", schedule: { [ID]: entry({ activa: false }) } },
  { name: "entrada sin bot", product: "Promo X", schedule: { [ID]: entry({ bot: false }) } },
  { name: "entrada libre", product: "Promo X", schedule: { [ID]: entry({}) } },
  { name: "entrada con días", product: "Promo X", schedule: { [ID]: entry({ dias: [1, 3, 5] }) } },
  { name: "entrada con los 7 días", product: "Promo X", schedule: { [ID]: entry({ dias: [0, 1, 2, 3, 4, 5, 6] }) } },
  { name: "ventana desde-hasta", product: "Promo X", schedule: { [ID]: entry({ desde: "12:00", hasta: "15:30" }) } },
  { name: "solo desde", product: "Promo X", schedule: { [ID]: entry({ desde: "19:00" }) } },
  { name: "solo hasta", product: "Promo X", schedule: { [ID]: entry({ hasta: "11:00" }) } },
  { name: "ventana con días", product: "Promo X", schedule: { [ID]: entry({ dias: [2, 4], desde: "18:00", hasta: "23:00" }) } },
  { name: "ventana que cruza la medianoche, todos los días", product: "Promo X", schedule: { [ID]: entry({ desde: "20:00", hasta: "01:00" }) } },
  { name: "20:00–00:00 todos los días", product: "Promo X", schedule: { [ID]: entry({ desde: "20:00", hasta: "00:00" }) } },
  { name: "20:00–00:00 solo viernes", product: "Promo X", schedule: { [ID]: entry({ dias: [5], desde: "20:00", hasta: "00:00" }) } },
  { name: "20:00–01:00 solo viernes", product: "Promo X", schedule: { [ID]: entry({ dias: [5], desde: "20:00", hasta: "01:00" }) } },
  { name: "20:00–01:00 viernes y sábado", product: "Promo X", schedule: { [ID]: entry({ dias: [5, 6], desde: "20:00", hasta: "01:00" }) } },
  { name: "solo hasta 00:00 (nunca se muestra)", product: "Promo X", schedule: { [ID]: entry({ hasta: "00:00" }) } },
  { name: "franja que cruza la medianoche, solo viernes", product: "Promo X", schedule: { [ID]: { ...entry({ dias: [5], franjas: ["merienda"] }), ventanas: [{ desde: "22:00", hasta: "02:00" }] } } },
  { name: "franjas con horario", product: "Promo X", schedule: { [ID]: { ...entry({ franjas: ["desayuno", "merienda"] }), ventanas: [{ desde: "08:00", hasta: "11:00" }, { desde: "16:00", hasta: "19:00" }] } } },
  { name: "franjas con días", product: "Promo X", schedule: { [ID]: { ...entry({ dias: [6, 0], franjas: ["merienda"] }), ventanas: [{ desde: "16:00", hasta: "19:00" }] } } },
  { name: "franjas sin horario cargado", product: "Promo X", schedule: { [ID]: { ...entry({ franjas: ["desayuno"] }), ventanas: [] } } },
];

describe("promoAvailability: equivalencia con promoShownNow (canal bot)", () => {
  // 2026-12-20 es domingo; se recorre la semana cada 30 minutos en hora de Buenos Aires (UTC-3).
  const start = Date.UTC(2026, 11, 20, 3, 0, 0);
  for (const c of CASES) {
    it(c.name, () => {
      const product = { id: ID, name: c.product };
      const av = promoAvailability(product, c.schedule);
      for (let i = 0; i < 7 * 48; i++) {
        const now = new Date(start + i * 30 * 60_000);
        assert.equal(allowsNow(av, now), promoShownNow(product, c.schedule, "bot", now), `${c.name} @ ${now.toISOString()} → ${JSON.stringify(av)}`);
      }
    });
  }
});

describe("promoAvailability: forma", () => {
  const product = { id: ID, name: "Promo X" };
  it("todo libre es null", () => {
    assert.equal(promoAvailability(product, {}), null);
    assert.equal(promoAvailability(product, { [ID]: entry({}) }), null);
    assert.equal(promoAvailability(product, { [ID]: entry({ dias: [0, 1, 2, 3, 4, 5, 6] }) }), null);
  });
  it("inactiva, sin bot o franjas sin horario: enabled false", () => {
    for (const e of [entry({ activa: false }), entry({ bot: false }), { ...entry({ franjas: ["desayuno"] }), ventanas: [] }]) {
      assert.deepEqual(promoAvailability(product, { [ID]: e }), { enabled: false, days: [], windows: [] });
    }
  });
  it("ventana y días", () => {
    assert.deepEqual(promoAvailability(product, { [ID]: entry({ dias: [5, 1], desde: "12:00", hasta: "15:00" }) }), { enabled: true, days: [1, 5], windows: [{ from: "12:00", to: "15:00" }] });
  });
  it("heurística: ALMUERZO hasta las 16 y CENA desde las 18", () => {
    assert.deepEqual(promoAvailability({ id: "x", name: "Promo ALMUERZO" }, {}), { enabled: true, days: [], windows: [{ from: null, to: "16:00" }] });
    assert.deepEqual(promoAvailability({ id: "x", name: "Promo CENA" }, {}), { enabled: true, days: [], windows: [{ from: "18:00", to: null }] });
  });
});

describe("promoAvailability: medianoche", () => {
  const product = { id: ID, name: "Promo X" };
  it("una sola ventana, sin partir", () => {
    assert.deepEqual(promoAvailability(product, { [ID]: entry({ dias: [5], desde: "20:00", hasta: "01:00" }) }), { enabled: true, days: [5], windows: [{ from: "20:00", to: "01:00" }] });
  });
  it("hasta 00:00 con desde cargado: to null; sin desde nunca se muestra", () => {
    assert.deepEqual(promoAvailability(product, { [ID]: entry({ desde: "20:00", hasta: "00:00" }) }), { enabled: true, days: [], windows: [{ from: "20:00", to: null }] });
    assert.deepEqual(promoAvailability(product, { [ID]: entry({ hasta: "00:00" }) }), { enabled: false, days: [], windows: [] });
  });
});

describe("sameAvailability", () => {
  it("compara por significado, no por forma", () => {
    assert.ok(sameAvailability(null, { enabled: true, days: [], windows: [] }));
    assert.ok(sameAvailability({ enabled: false, days: [1], windows: [{ from: "10:00", to: "11:00" }] }, { enabled: false, days: [], windows: [] }));
    assert.ok(sameAvailability({ enabled: true, days: [3, 1], windows: [] }, { enabled: true, days: [1, 3], windows: [] }));
    assert.ok(!sameAvailability(null, { enabled: false, days: [], windows: [] }));
    assert.ok(!sameAvailability({ enabled: true, days: [1], windows: [] }, null));
  });
});

describe("planPublish: disponibilidad de promos vinculadas", () => {
  const app = [{ id: ID, name: "Promo CENA", priceCents: 2_000_000, imageUrl: "", isActive: true }];
  const links = [{ appProductId: ID, siteId: "bombazo", siteVariantId: null, kind: "promotion" as const, pushedImageUrl: null }];
  const base = { name: "Bombazo", price: 20000, active: true, channel: "ambos", image_url: null, items: [] };
  const plan = (promo: Record<string, unknown>, promoSchedule?: PromoSchedule) =>
    planPublish({ appProducts: app, links, catalog: [], promotions: promotionsSchema.parse([{ id: "bombazo", ...base, ...promo }]), promoSchedule });

  it("manda availability cuando difiere de lo que devuelve el sitio", () => {
    const { ops } = plan({ availability: null }, {});
    assert.equal(ops.length, 1);
    assert.deepEqual(ops[0].body.availability, { enabled: true, days: [], windows: [{ from: "18:00", to: null }] });
    assert.ok(ops[0].changes.some((c) => /disponibilidad/i.test(c)));
  });

  it("no manda nada si ya coincide (aunque el sitio la guarde con otra forma)", () => {
    assert.equal(plan({ availability: { enabled: true, days: [], windows: [{ from: "18:00", to: null }] } }, {}).ops.length, 0);
  });

  it("promo libre y el sitio devuelve el objeto equivalente a null: no cambia", () => {
    const free = [{ ...app[0], name: "Promo X" }];
    const p = planPublish({ appProducts: free, links, catalog: [], promotions: promotionsSchema.parse([{ id: "bombazo", ...base, availability: { enabled: true, days: [], windows: [] } }]), promoSchedule: {} });
    assert.equal(p.ops.length, 0);
  });

  it("si el sitio todavía no devuelve el campo (versión vieja), no lo manda ni falla", () => {
    const { ops } = plan({}, {});
    assert.equal(ops.length, 0);
  });

  it("sin programación disponible en la corrida, tampoco lo manda", () => {
    assert.equal(plan({ availability: null }, undefined).ops.length, 0);
  });

  it("usa la programación guardada del producto vinculado", () => {
    const { ops } = plan({ availability: null }, { [ID]: entry({ bot: false }) });
    assert.deepEqual(ops[0].body.availability, { enabled: false, days: [], windows: [] });
  });
});
