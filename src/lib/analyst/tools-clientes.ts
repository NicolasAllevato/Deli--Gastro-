import type { AgentTool } from "../agent/loop.ts";
import { newVsReturning, repurchaseRate, reviewsSummary } from "../reports/analytics.ts";
import { inBounds } from "../reports/range.ts";
import { RANGE_ONLY_PROPS, defineTool, header, periodOf, rangeOnly, round1, type ToolEnv } from "./tool-kit.ts";

const FREQUENCY_BANDS = [
  { label: "1 pedido", min: 1, max: 1 },
  { label: "2 pedidos", min: 2, max: 2 },
  { label: "3 a 4 pedidos", min: 3, max: 4 },
  { label: "5 o más pedidos", min: 5, max: Infinity },
] as const;

export function clientesTools(env: ToolEnv): AgentTool[] {
  const now = env.source.now;

  return [
    defineTool(env, {
      name: "get_new_vs_returning",
      description: "Clientes nuevos (primer pedido en el período) frente a los que ya habían pedido, con los pedidos de cada grupo y la tasa de recompra.",
      properties: RANGE_ONLY_PROPS,
      required: ["range"],
      schema: rangeOnly,
      run: async ({ range }) => {
        const p = periodOf(range, now);
        const split = newVsReturning((await env.source.report()).orders, p.bounds);
        return { ...header(p), ...split, repurchaseRate: repurchaseRate(split) };
      },
    }),

    defineTool(env, {
      name: "get_customer_frequency",
      description: "Frecuencia de compra: cuántos clientes pidieron 1, 2, 3-4 o 5+ veces en el período, pedidos por cliente y qué parte de la facturación vino de los más frecuentes. Sin nombres.",
      properties: RANGE_ONLY_PROPS,
      required: ["range"],
      schema: rangeOnly,
      run: async ({ range }) => {
        const p = periodOf(range, now);
        const perClient = new Map<string, { orders: number; spent: number }>();
        for (const o of (await env.source.report()).orders) {
          if (o.status === "Cancelado" || !o.client_id || !inBounds(o.created_at, p.bounds)) continue;
          const cur = perClient.get(o.client_id) ?? { orders: 0, spent: 0 };
          perClient.set(o.client_id, { orders: cur.orders + 1, spent: cur.spent + Number(o.total) });
        }
        const list = [...perClient.values()].sort((a, b) => b.spent - a.spent);
        const total = list.reduce((s, c) => s + c.spent, 0);
        const topN = Math.max(1, Math.ceil(list.length * 0.1));
        const topSpent = list.slice(0, topN).reduce((s, c) => s + c.spent, 0);
        return {
          ...header(p),
          customers: list.length,
          avgOrdersPerCustomer: list.length > 0 ? round1(list.reduce((s, c) => s + c.orders, 0) / list.length) : null,
          bands: FREQUENCY_BANDS.map((b) => ({ band: b.label, customers: list.filter((c) => c.orders >= b.min && c.orders <= b.max).length })),
          top10PctRevenueShare: total > 0 ? Math.round((topSpent / total) * 1000) / 10 : null,
        };
      },
    }),

    defineTool(env, {
      name: "get_inactive_customers",
      description: "Clientes registrados con pedidos que dejaron de pedir hace más de 30, 60 y 90 días (base para campañas de reactivación).",
      properties: {},
      required: [],
      schema: rangeOnly.partial().strict(),
      run: async () => env.source.inactive(),
    }),

    defineTool(env, {
      name: "get_loyalty_credit",
      description: "Fidelidad y saldo a favor: clientes por nivel, puntos en circulación, puntos ganados y canjeados en el período, clientes con saldo a favor y su monto, movimientos de saldo.",
      properties: RANGE_ONLY_PROPS,
      required: ["range"],
      schema: rangeOnly,
      run: async ({ range }) => {
        const p = periodOf(range, now);
        return { ...header(p), ...(await env.source.loyalty(p.bounds)) };
      },
    }),

    defineTool(env, {
      name: "get_reviews_summary",
      description: "Reseñas internas del período (encuestas post-entrega): cantidad, promedio de estrellas, distribución y cuántas fueron bajas (3 o menos).",
      properties: RANGE_ONLY_PROPS,
      required: ["range"],
      schema: rangeOnly,
      run: async ({ range }) => {
        const p = periodOf(range, now);
        return { ...header(p), ...reviewsSummary((await env.source.report()).reviews, p.bounds) };
      },
    }),

    defineTool(env, {
      name: "get_complaints",
      description: "Reclamos de clientes del período: total, por categoría (demora, llegó frío, faltante, cobro...), por estado, tiempo medio hasta resolver, compensaciones y cuántos siguen abiertos.",
      properties: RANGE_ONLY_PROPS,
      required: ["range"],
      schema: rangeOnly,
      run: async ({ range }) => {
        const p = periodOf(range, now);
        return { ...header(p), ...(await env.source.reclamos(p.bounds)) };
      },
    }),

    defineTool(env, {
      name: "get_google_reviews",
      description: "Reseñas de Google Maps del local: promedio general, total y promedio de las más recientes (sin autores ni textos).",
      properties: {},
      required: [],
      schema: rangeOnly.partial().strict(),
      run: async () => env.source.google(),
    }),
  ];
}
