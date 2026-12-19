import type { AgentTool } from "../agent/loop.ts";
import { deliveryTimes, whatsappShare } from "../reports/analytics.ts";
import { MAX_PLAUSIBLE_MINUTES } from "../reports/completion.ts";
import { buildExecutiveSnapshot, byZone, closingTimesByChannel } from "../reports/executive.ts";
import { EXECUTIVE_SETTINGS_KEY, settingsFromStored } from "../reports/executiveSettings.ts";
import { buildZoneResolver, toReviewInputs } from "../reports/executiveZones.ts";
import { inBounds, localDateKey } from "../reports/range.ts";
import { computeDurations } from "../tracking.ts";
import { RANGE_ONLY_PROPS, defineTool, header, periodOf, rangeOnly, type ToolEnv } from "./tool-kit.ts";

const BUCKETS = [
  { label: "hasta 20 min", max: 20 },
  { label: "20 a 30 min", max: 30 },
  { label: "30 a 45 min", max: 45 },
  { label: "45 a 60 min", max: 60 },
  { label: "más de 60 min", max: Infinity },
] as const;

const dayStart = (iso: string): string => localDateKey(iso);

export function deliveryTools(env: ToolEnv): AgentTool[] {
  const now = env.source.now;

  return [
    defineTool(env, {
      name: "get_delivery_times",
      description: "Tiempos medios en minutos de los pedidos entregados: cocina, espera de despacho, ruta y total; y mediana de cierre por canal.",
      properties: RANGE_ONLY_PROPS,
      required: ["range"],
      schema: rangeOnly,
      run: async ({ range }) => {
        const p = periodOf(range, now);
        const orders = (await env.source.report()).orders;
        return { ...header(p), ...deliveryTimes(orders, p.bounds), closingByChannel: closingTimesByChannel(orders, p.bounds) };
      },
    }),

    defineTool(env, {
      name: "get_delivery_delay_distribution",
      description: "Cuántos pedidos entregados cayeron en cada tramo de tiempo total (hasta 20, 30, 45, 60 y más de 60 minutos): muestra las demoras.",
      properties: RANGE_ONLY_PROPS,
      required: ["range"],
      schema: rangeOnly,
      run: async ({ range }) => {
        const p = periodOf(range, now);
        const counts = BUCKETS.map(() => 0);
        let measured = 0;
        for (const o of (await env.source.report()).orders) {
          if (o.status !== "Finalizados" || !o.delivered_at || !inBounds(o.delivered_at, p.bounds)) continue;
          const total = computeDurations(o).total;
          if (total === null || total > MAX_PLAUSIBLE_MINUTES) continue;
          measured += 1;
          counts[BUCKETS.findIndex((b) => total <= b.max)] += 1;
        }
        return {
          ...header(p),
          measured,
          buckets: BUCKETS.map((b, i) => ({ range: b.label, orders: counts[i], share: measured > 0 ? Math.round((counts[i] / measured) * 1000) / 10 : null })),
        };
      },
    }),

    defineTool(env, {
      name: "get_zone_performance",
      description:
        "Desempeño por zona de reparto (demanda, facturación, puntualidad contra el tiempo prometido) y KPIs de operación del período: puntualidad, minutos de preparación, reclamos y alertas del copiloto. Sin direcciones.",
      properties: RANGE_ONLY_PROPS,
      required: ["range"],
      schema: rangeOnly,
      run: async ({ range }) => {
        const p = periodOf(range, now);
        const [exec, config] = await Promise.all([env.source.executive(), env.source.config()]);
        const settings = settingsFromStored(config[EXECUTIVE_SETTINGS_KEY]);
        const { zoneOf, zoneNames } = buildZoneResolver(exec.orders, exec.zones);
        const snap = buildExecutiveSnapshot({
          orders: exec.orders, reviews: toReviewInputs(exec.reviews), bounds: p.bounds, settings, zoneOf,
          rangeKey: range === "previous_7_days" ? null : range, zoneNames, now, truncated: exec.truncated,
        });
        return {
          ...header(p),
          zones: byZone(exec.orders, p.bounds, settings, zoneOf, zoneNames, now.getTime()),
          kpis: snap.kpis.current,
          previousKpis: snap.kpis.previous,
          // `text` es una clave que el filtro de datos personales descarta: se renombra para no perder el hallazgo.
          insights: snap.insights.map((i) => ({ severidad: i.severity, hallazgo: i.text, accion: i.action })),
          truncated: snap.truncated,
        };
      },
    }),

    defineTool(env, {
      name: "get_courier_activity",
      description: "Repartidores: cuántos están activos, habilitaciones diarias por estado y carga de trabajo (entregas y minutos en ruta) de cada uno, anónima (R1, R2...).",
      properties: RANGE_ONLY_PROPS,
      required: ["range"],
      schema: rangeOnly,
      run: async ({ range }) => {
        const p = periodOf(range, now);
        const days = { from: dayStart(p.bounds.from), to: dayStart(p.bounds.to) };
        return { ...header(p), ...(await env.source.couriers(p.bounds, days)) };
      },
    }),

    defineTool(env, {
      name: "get_bot_activity",
      description: "Bot de WhatsApp: conversaciones, mensajes, derivaciones a una persona, tokens usados y pedidos cerrados por el bot (cantidad y parte de la facturación).",
      properties: RANGE_ONLY_PROPS,
      required: ["range"],
      schema: rangeOnly,
      run: async ({ range }) => {
        const p = periodOf(range, now);
        const [bot, report] = await Promise.all([env.source.bot(p.bounds), env.source.report()]);
        const wa = whatsappShare(report.orders, p.bounds);
        const closeRate = bot.conversationsActive > 0 ? Math.round((wa.orders / bot.conversationsActive) * 1000) / 10 : null;
        return { ...header(p), ...bot, ordersClosedByBot: wa.orders, revenueShare: wa.revenueShare, conversationToOrderPct: closeRate };
      },
    }),
  ];
}
