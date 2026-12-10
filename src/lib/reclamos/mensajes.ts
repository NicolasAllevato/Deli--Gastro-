/** Textos que recibe el cliente desde el panel de reclamos (puros, testeables). */

/** WhatsApp solo deja escribir texto libre durante las 24 h posteriores al último mensaje del cliente. */
export const WINDOW_MS = 24 * 60 * 60 * 1000;

export function dentroDeVentana(lastInboundAt: string | null, now: Date = new Date()): boolean {
  if (!lastInboundAt) return false;
  const t = new Date(lastInboundAt).getTime();
  return Number.isFinite(t) && now.getTime() - t <= WINDOW_MS;
}

export interface Compensacion {
  tipo: "puntos" | "descuento" | "saldo";
  valor: number;
}

export type TipoCompensacion = Compensacion["tipo"] | "ninguna";

/**
 * Textos del aviso de cierre de un reclamo (el local ya lo resolvió: no se espera respuesta del cliente). Los mismos textos sirven
 * para la plantilla de Meta y para OpenWA. Placeholders de plantilla:
 *   {{1}} = número del reclamo, {{2}} = solución escrita por el local,
 *   {{3}} = línea de compensación ya armada (una de LINEA_COMPENSACION con su valor), o el cierre sin compensación.
 * Con una plantilla de Meta de una sola variable por línea, usar CIERRE_PLANTILLA con {{3}} = `lineaCompensacion(...)`;
 * con variantes por tipo, usar LINEA_COMPENSACION[tipo], donde {{1}} es el valor (puntos, pesos o porcentaje).
 */
export const CIERRE_PLANTILLA = "Sobre tu reclamo #{{1}}: {{2}}\n{{3}}\nDamos el reclamo por cerrado, no hace falta que respondas. Si necesitás algo más, escribinos 🙏";

/** Línea según la compensación. En estas plantillas {{1}} es el valor: cantidad de puntos, pesos o porcentaje. */
export const LINEA_COMPENSACION: Record<TipoCompensacion, string> = {
  ninguna: "Gracias por avisarnos y disculpá las molestias.",
  puntos: "Te sumamos {{1}} puntos a tu cuenta 🎁",
  saldo: "Te acreditamos ${{1}} de saldo a favor para tu próxima compra 🎁 (se descuenta solo al pedir).",
  // Tipo viejo: la app lo convierte en saldo en pesos antes de avisar; solo queda para reclamos anteriores.
  descuento: "Tenés un {{1}}% de descuento en tu próximo pedido 🎁 (avisanos al pedir).",
};

const fill = (template: string, vars: readonly (string | number)[]): string => template.replace(/\{\{(\d+)\}\}/g, (_m, n: string) => String(vars[Number(n) - 1] ?? ""));

/** Línea de compensación lista para mostrar (sin compensación: agradecimiento). */
export function lineaCompensacion(compensacion: Compensacion | null | undefined): string {
  return compensacion ? fill(LINEA_COMPENSACION[compensacion.tipo], [compensacion.valor]) : LINEA_COMPENSACION.ninguna;
}

/** Variables {{1}}, {{2}}, {{3}} de CIERRE_PLANTILLA para este reclamo. */
export function variablesCierre(numero: number, resolucion: string, compensacion: Compensacion | null | undefined): [string, string, string] {
  return [String(numero), resolucion.trim(), lineaCompensacion(compensacion)];
}

/**
 * Mensaje al cliente al cerrar el reclamo: la solución, la compensación (si hubo) y que el reclamo queda cerrado.
 * Una consulta (`consulta = true`) lleva la respuesta sin hablar de reclamo, número ni compensación.
 */
export function mensajeResolucion(numero: number, resolucion: string, compensacion: Compensacion | null | undefined, consulta = false): string {
  if (consulta) return `Sobre tu consulta: ${resolucion.trim()}\nGracias por escribirnos 🙏`;
  return fill(CIERRE_PLANTILLA, variablesCierre(numero, resolucion, compensacion));
}
