import { z } from "zod";
import type { AgentTool } from "../agent/loop.ts";
import {
  buildIndicators, deliveryTimes, ordersByHour, peakHour, salesSummary, serviceMix, type GroupBy,
} from "../reports/analytics.ts";
import { byChannel } from "../reports/executive.ts";
import { elapsedDays, inBounds, localDateKey } from "../reports/range.ts";
import { RANGE_ONLY_PROPS, dayRange, defineTool, header, pct, periodOf, rangeOnly, rangeSchema, type ToolEnv } from "./tool-kit.ts";

const WEEKDAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"] as const;

export function ventasTools(env: ToolEnv): AgentTool[] {
  const now = env.source.now;

  return [
    defineTool(env, {
      name: "get_sales_summary",
      description: "Ventas del período: ingresos, pedidos, ticket promedio, envíos, descuentos (discounts: importe ya descontado del total cobrado; discountedOrders: cantidad) y cancelaciones; opcionalmente agrupadas por día, canal o forma de pago.",
      properties: { ...RANGE_ONLY_PROPS, group_by: { type: "string", enum: ["none", "day", "channel", "payment"] } },
      required: ["range"],
      schema: z.object({ range: rangeSchema, group_by: z.enum(["none", "day", "channel", "payment"]).default("none") }),
      run: async ({ range, group_by }) => {
        const p = periodOf(range, now);
        return { ...header(p), ...salesSummary((await env.source.report()).orders, p.bounds, group_by as GroupBy) };
      },
    }),

    defineTool(env, {
      name: "get_sales_by_origin",
      description:
        "Ventas por origen: local de Fudo (delivery, take away), PedidosYa, Rappi, Morfy, WhatsApp, web y mostrador, con pedidos, ingresos, ticket y cancelados; más el reparto por modalidad.",
      properties: RANGE_ONLY_PROPS,
      required: ["range"],
      schema: rangeOnly,
      run: async ({ range }) => {
        const p = periodOf(range, now);
        const orders = (await env.source.report()).orders;
        return { ...header(p), origins: byChannel(orders, p.bounds), modalidad: serviceMix(orders, p.bounds) };
      },
    }),

    defineTool(env, {
      name: "get_sales_by_hour",
      description: "Pedidos por hora del día (hora de Buenos Aires) o por día de la semana, con la hora pico. Sirve para decidir turnos y refuerzos.",
      properties: { ...RANGE_ONLY_PROPS, by: { type: "string", enum: ["hour", "weekday"] } },
      required: ["range"],
      schema: z.object({ range: rangeSchema, by: z.enum(["hour", "weekday"]).default("hour") }),
      run: async ({ range, by }) => {
        const p = periodOf(range, now);
        const orders = (await env.source.report()).orders;
        if (by === "hour") {
          const hourly = ordersByHour(orders, p.bounds);
          return { ...header(p), hourly, peak: peakHour(hourly) };
        }
        const days = new Map<number, { orders: number; revenue: number }>();
        for (const o of orders) {
          if (o.status === "Cancelado" || !inBounds(o.created_at, p.bounds)) continue;
          const dow = new Date(`${localDateKey(o.created_at)}T12:00:00Z`).getUTCDay();
          const cur = days.get(dow) ?? { orders: 0, revenue: 0 };
          days.set(dow, { orders: cur.orders + 1, revenue: cur.revenue + Number(o.total) });
        }
        const weekday = [...days.entries()].sort((a, b) => a[0] - b[0]).map(([d, v]) => ({ day: WEEKDAYS[d], orders: v.orders, revenue: Math.round(v.revenue) }));
        return { ...header(p), weekday };
      },
    }),

    defineTool(env, {
      name: "compare_periods",
      description:
        "Compara el período con el anterior de igual avance (ej. esta semana vs la anterior): pedidos, ingresos, ticket promedio, cancelaciones, clientes nuevos y tiempo de entrega, con variación porcentual.",
      properties: RANGE_ONLY_PROPS,
      required: ["range"],
      schema: rangeOnly,
      run: async ({ range }) => {
        const p = periodOf(range, now);
        const orders = (await env.source.report()).orders;
        const cur = salesSummary(orders, p.bounds, "none");
        const ind = buildIndicators(orders, p.bounds, p.previous, elapsedDays(p.bounds, now));
        const prev = ind.previous;
        const whole = salesSummary(orders, { from: p.previous.from, to: p.bounds.from }, "none");
        const cut = p.previous.to < p.bounds.from;
        return {
          ...header(p),
          previousFrom: dayRange(p.previous).from,
          previousTo: dayRange(p.previous).to,
          hasPreviousData: prev.hasData,
          current: { orders: cur.orders, revenue: cur.revenue, avgTicket: cur.avgTicket, cancelled: cur.cancelled, avgDeliveryMinutes: deliveryTimes(orders, p.bounds).avgTotal },
          previous: { orders: prev.orders, revenue: prev.revenue, avgTicket: prev.avgTicket, cancelled: prev.cancelled, newCustomers: prev.newCustomers, avgDeliveryMinutes: prev.avgDeliveryMinutes },
          ...(cut && {
            nota: "El período actual sigue en curso: el anterior está cortado al mismo avance para comparar parejo. previousWhole es el anterior completo; si das las dos cifras, aclará cuál es cuál.",
            previousWhole: { ...dayRange({ from: p.previous.from, to: p.bounds.from }), orders: whole.orders, revenue: whole.revenue, avgTicket: whole.avgTicket },
          }),
          changePct: { orders: pct(cur.orders, prev.orders), revenue: pct(cur.revenue, prev.revenue), avgTicket: pct(cur.avgTicket, prev.avgTicket) },
          ordersPerDay: ind.ordersPerDay,
        };
      },
    }),
  ];
}
