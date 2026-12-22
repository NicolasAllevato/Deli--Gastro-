import { z } from "zod";
import type { AgentTool } from "../agent/loop.ts";
import { productSales, normalizeProductName, type SalesRow } from "../reports/product-sales.ts";
import { promoScheduleFromConfig } from "../promos-schedule.ts";
import { RANGE_ONLY_PROPS, dayRange, defineTool, header, pct, periodOf, rangeOnly, rangeSchema, type ToolEnv } from "./tool-kit.ts";

const BIG = 1000;

const byName = (rows: readonly SalesRow[]) => new Map(rows.map((r) => [normalizeProductName(r.name), r]));

interface Trend {
  name: string;
  units: number;
  previousUnits: number;
  changePct: number | null;
}

function trends(current: readonly SalesRow[], previous: readonly SalesRow[], limit: number) {
  const prev = byName(previous);
  const rows: Trend[] = current.map((r) => {
    const before = prev.get(normalizeProductName(r.name))?.units ?? 0;
    return { name: r.name, units: r.units, previousUnits: before, changePct: pct(r.units, before) };
  });
  // También los que se vendían antes y hoy no figuran: son la caída más fuerte.
  const now = byName(current);
  for (const r of previous) if (!now.has(normalizeProductName(r.name))) rows.push({ name: r.name, units: 0, previousUnits: r.units, changePct: -100 });
  const delta = (t: Trend) => t.units - t.previousUnits;
  return {
    rising: rows.filter((t) => delta(t) > 0).sort((a, b) => delta(b) - delta(a)).slice(0, limit),
    falling: rows.filter((t) => delta(t) < 0).sort((a, b) => delta(a) - delta(b)).slice(0, limit),
  };
}

export function productosTools(env: ToolEnv): AgentTool[] {
  const now = env.source.now;

  return [
    defineTool(env, {
      name: "get_top_products",
      description: "Más vendidos del período en dos tablas: combos (unidades y monto) y productos (los que vinieron dentro de combos suman unidades pero $0).",
      properties: { ...RANGE_ONLY_PROPS, limit: { type: "integer", minimum: 1, maximum: 20 } },
      required: ["range"],
      schema: z.object({ range: rangeSchema, limit: z.number().int().min(1).max(20).default(8) }),
      run: async ({ range, limit }) => {
        const p = periodOf(range, now);
        const d = await env.source.report();
        return { ...header(p), ...productSales(d.orders, p.bounds, d.priceByName, limit, d.comboRules) };
      },
    }),

    defineTool(env, {
      name: "get_product_trends",
      description: "Productos y combos que suben y que caen contra el período anterior (unidades y variación %), incluidos los que dejaron de venderse.",
      properties: { ...RANGE_ONLY_PROPS, limit: { type: "integer", minimum: 1, maximum: 15 } },
      required: ["range"],
      schema: z.object({ range: rangeSchema, limit: z.number().int().min(1).max(15).default(6) }),
      run: async ({ range, limit }) => {
        const p = periodOf(range, now);
        const d = await env.source.report();
        const cur = productSales(d.orders, p.bounds, d.priceByName, BIG, d.comboRules);
        const prev = productSales(d.orders, p.previous, d.priceByName, BIG, d.comboRules);
        return { ...header(p), previousFrom: dayRange(p.previous).from, combos: trends(cur.combos, prev.combos, limit), products: trends(cur.products, prev.products, limit) };
      },
    }),

    defineTool(env, {
      name: "get_products_without_sales",
      description: "Productos activos de la carta que NO se vendieron en el período (candidatos a sacar, promocionar o revisar precio).",
      properties: RANGE_ONLY_PROPS,
      required: ["range"],
      schema: rangeOnly,
      run: async ({ range }) => {
        const p = periodOf(range, now);
        const d = await env.source.report();
        const sold = productSales(d.orders, p.bounds, d.priceByName, BIG, d.comboRules);
        const soldNames = new Set([...sold.products, ...sold.combos].map((r) => normalizeProductName(r.name)));
        const active = (await env.source.catalog()).filter((c) => c.active);
        const idle = active.filter((c) => !soldNames.has(normalizeProductName(c.name)));
        return {
          ...header(p),
          activeProducts: active.length,
          withoutSales: idle.length,
          examples: idle.slice(0, 25).map((c) => ({ name: c.name, category: c.category, price: c.price })),
        };
      },
    }),

    defineTool(env, {
      name: "get_promos",
      description: "Promos y combos de Fudo: cuáles hay activas, su programación (días, horario, canales portal/bot) y cuánto vendieron en el período.",
      properties: RANGE_ONLY_PROPS,
      required: ["range"],
      schema: rangeOnly,
      run: async ({ range }) => {
        const p = periodOf(range, now);
        const d = await env.source.report();
        const sold = byName(productSales(d.orders, p.bounds, d.priceByName, BIG, d.comboRules).combos);
        const schedule = promoScheduleFromConfig(await env.source.config());
        const catalog = new Map((await env.source.catalog()).map((c) => [c.id, c]));
        const scheduled = Object.entries(schedule).slice(0, 30).map(([id, s]) => {
          const prod = catalog.get(id);
          return {
            name: prod?.name ?? "(promo sin producto)",
            active: s.activa && (prod?.active ?? false),
            days: s.dias, from: s.desde, to: s.hasta, ...(s.franjas?.length ? { slots: s.franjas, slotHours: s.ventanas } : {}), portal: s.portal, bot: s.bot,
            unitsSold: prod ? (sold.get(normalizeProductName(prod.name))?.units ?? 0) : 0,
          };
        });
        const combosSold = [...sold.values()].sort((a, b) => b.units - a.units).slice(0, 10);
        return { ...header(p), scheduledPromos: scheduled, scheduledCount: Object.keys(schedule).length, topCombosSold: combosSold };
      },
    }),
  ];
}
