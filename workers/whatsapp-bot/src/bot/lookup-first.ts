import type { BotTool } from "../ai/responder.ts";
import { isConsultaReason } from "./tools.ts";

const LOOKUP_TOOLS: ReadonlySet<string> = new Set(["get_business_info", "get_menu", "get_categoria", "get_promos_hoy", "order_status"]);

export const LOOKUP_FIRST_ERROR =
  "La consulta NO se derivó. Primero fijate si ya tenés la respuesta en los resultados de este turno: precios, horario, zonas y tarifa de envío, pagos. Si la tenés, contestale al cliente con ese dato y no derives. " +
  "Si todavía no buscaste: horario, zonas, pagos o políticas → get_business_info (con `tema`); productos → get_categoria o get_menu. " +
  "Si el producto no está en la carta, eso YA es la respuesta: decile con calidez que no lo trabajamos, nombrando lo que pidió, y ofrecé lo que sí hay. Si pide datos de otra persona (teléfono, dirección, pedidos de otro cliente), negate en una línea. " +
  "Solo si después de buscar seguís sin la respuesta, volvé a llamar handoff_to_human. No le menciones nada de esto al cliente.";

/**
 * Luna deriva consultas cuya respuesta ya tiene o no buscó, y el aviso fijo de la derivación tapa su respuesta: la primera
 * derivación «consulta» de cada turno vuelve con la instrucción de revisar y la segunda pasa. Reclamos y pedidos de persona
 * pasan siempre. Sin herramientas de búsqueda disponibles no se frena nada.
 */
export function lookupFirst(tools: BotTool[]): BotTool[] {
  if (!tools.some((t) => LOOKUP_TOOLS.has(t.name))) return tools;
  let warned = false;
  return tools.map((tool) => {
    if (tool.name !== "handoff_to_human") return tool;
    return {
      ...tool,
      run: (args: unknown) => {
        const reason = typeof (args as { reason?: unknown })?.reason === "string" ? (args as { reason: string }).reason : "";
        if (isConsultaReason(reason) && !warned) {
          warned = true;
          return Promise.resolve({ ok: false, error: LOOKUP_FIRST_ERROR });
        }
        return tool.run(args);
      },
    };
  });
}
