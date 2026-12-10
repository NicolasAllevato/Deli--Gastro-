/** Lo mínimo de un pedido que hace falta para clasificarlo por canal. */
export interface ChannelOrder {
  channel: string;
  fudo_source?: string | null;
  fudo_sale_type?: string | null;
}

const EAT_IN = "EAT-IN";

/** Las ventas de salón no entran a ningún informe; un pedido sin tipo de venta sí cuenta. */
export const isReportable = (o: Pick<ChannelOrder, "fudo_sale_type">): boolean => o.fudo_sale_type !== EAT_IN;

export function reportableOnly<T extends Pick<ChannelOrder, "fudo_sale_type">>(orders: readonly T[]): T[] {
  return orders.filter(isReportable);
}

const APP_SOURCES: ReadonlySet<string> = new Set(["pedidosya", "rappi", "morfy"]);
const SALE_TYPE_KEY: Readonly<Record<string, string>> = { DELIVERY: "local_delivery", TAKEAWAY: "local_takeaway" };

/** Fila fija de los informes: orden de aparición y etiqueta de cada canal. */
export const CHANNEL_LABELS: Readonly<Record<string, string>> = {
  web: "Web",
  whatsapp: "WhatsApp",
  mostrador: "Mostrador",
  local_delivery: "Delivery",
  local_takeaway: "Take away / Mostrador",
  pedidosya: "PedidosYa",
  rappi: "Rappi",
  morfy: "Morfy",
};

const CHANNEL_ORDER: readonly string[] = Object.keys(CHANNEL_LABELS);

/**
 * Canal de un pedido para los informes. Los de Fudo se abren por origen: las apps (PedidosYa, Rappi, Morfy)
 * van en su propia fila y el local se abre en delivery / take away según el tipo de venta.
 */
export function channelKey(o: ChannelOrder): string {
  if (o.channel !== "fudo") return o.channel;
  const source = o.fudo_source || "fudo";
  if (APP_SOURCES.has(source)) return source;
  const sub = o.fudo_sale_type ? SALE_TYPE_KEY[o.fudo_sale_type] : undefined;
  return sub ?? source;
}

/** Compara claves de canal con el orden fijo; las desconocidas van al final, por nombre. */
export function compareChannels(a: string, b: string): number {
  const ia = CHANNEL_ORDER.indexOf(a);
  const ib = CHANNEL_ORDER.indexOf(b);
  if (ia !== -1 || ib !== -1) return (ia === -1 ? Infinity : ia) - (ib === -1 ? Infinity : ib);
  return a.localeCompare(b);
}
