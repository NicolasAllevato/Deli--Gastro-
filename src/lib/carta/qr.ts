import { PEDIDOS_ORIGIN } from "../auth/host-routing.ts";

/** Dirección que lleva el QR de las mesas: siempre la carta web del portal de pedidos. */
export const CARTA_URL = `${PEDIDOS_ORIGIN}/carta`;
/** Margen blanco del QR, en módulos (el mínimo que pide el estándar). */
export const QR_BORDE = 4;
/** Lado mínimo del PNG, en píxeles. */
export const QR_PNG_MIN_PX = 1024;

type Uqr = typeof import("uqr");

export interface QrGenerado {
  /** Módulos oscuros (true) y claros, sin margen (el margen lo agregan el SVG y el PNG). */
  matriz: boolean[][];
  svg: string;
}

/** Corrección de errores M. La librería se carga recién acá: no pesa en el resto del admin. */
export async function crearQr(url: string = CARTA_URL, cargar: () => Promise<Uqr> = () => import("uqr")): Promise<QrGenerado> {
  const { encode, renderSVG } = await cargar();
  return { matriz: encode(url, { ecc: "M", border: 0 }).data, svg: renderSVG(url, { ecc: "M", border: QR_BORDE }) };
}

/** Píxeles por módulo para que el PNG (con margen) mida al menos `QR_PNG_MIN_PX`. */
export function pixelesPorModulo(modulos: number): number {
  return Math.ceil(QR_PNG_MIN_PX / (modulos + 2 * QR_BORDE));
}

/** PNG (data URL) del QR sobre fondo blanco con el margen reglamentario. Solo en el navegador. */
export function qrAPng(matriz: readonly (readonly boolean[])[]): string {
  const modulos = matriz.length;
  const escala = pixelesPorModulo(modulos);
  const lado = (modulos + 2 * QR_BORDE) * escala;
  const canvas = document.createElement("canvas");
  canvas.width = lado;
  canvas.height = lado;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("El navegador no pudo dibujar el QR.");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, lado, lado);
  ctx.fillStyle = "#000000";
  matriz.forEach((fila, y) => fila.forEach((oscuro, x) => oscuro && ctx.fillRect((x + QR_BORDE) * escala, (y + QR_BORDE) * escala, escala, escala)));
  return canvas.toDataURL("image/png");
}

export const svgADataUrl = (svg: string): string => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
