import type { AgentTool } from "../agent/loop.ts";
import { RANGE_ONLY_PROPS, defineTool, header, periodOf, rangeOnly, type ToolEnv } from "./tool-kit.ts";

const HOUR_MS = 3_600_000;

/** Un sync sin corrida OK reciente (o con fallas) es una alerta; el umbral es holgado para no dar falsas alarmas. */
const STALE_HOURS = 6;

export function saludTools(env: ToolEnv): AgentTool[] {
  const now = env.source.now;
  const stale = (iso: string | null): boolean => iso === null || now.getTime() - new Date(iso).getTime() > STALE_HOURS * HOUR_MS;

  return [
    defineTool(env, {
      name: "get_sync_health",
      description: "Sincronización con Fudo (catálogo, ventas, clientes): corridas y fallas del período, última corrida y última exitosa, y errores recientes.",
      properties: RANGE_ONLY_PROPS,
      required: ["range"],
      schema: rangeOnly,
      run: async ({ range }) => {
        const p = periodOf(range, now);
        const s = await env.source.fudoSync(p.bounds);
        return { ...header(p), kinds: s.kinds.map((k) => ({ ...k, staleOver6h: stale(k.lastOkAt) })), recentErrors: s.recentErrors };
      },
    }),

    defineTool(env, {
      name: "get_site_publish_health",
      description: "Publicación de la carta al sitio web: corridas (manual, cron, por cambio), fallas, última corrida y última exitosa, errores recientes.",
      properties: RANGE_ONLY_PROPS,
      required: ["range"],
      schema: rangeOnly,
      run: async ({ range }) => {
        const p = periodOf(range, now);
        const s = await env.source.sitePublish(p.bounds);
        return { ...header(p), ...s, staleOver6h: stale(s.lastOkAt) };
      },
    }),

    defineTool(env, {
      name: "get_order_pipeline_health",
      description: "Salud de los pedidos: estado del envío a Fudo, pedidos abiertos hace demasiado, delivery sin ubicación en el mapa y encuestas sin enviar.",
      properties: RANGE_ONLY_PROPS,
      required: ["range"],
      schema: rangeOnly,
      run: async ({ range }) => {
        const p = periodOf(range, now);
        return { ...header(p), ...(await env.source.orderHealth(p.bounds)) };
      },
    }),
  ];
}
