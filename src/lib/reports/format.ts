/** Textos y formatos del tablero de informes. Sin dependencias: se prueba con node:test. */

export type Tone = "up" | "down" | "flat";

export interface Delta {
  text: string;
  tone: Tone;
}

const WEEKDAYS = ["Dom", "Lun", "Mar", "Mié", "Jue", "Vie", "Sáb"] as const;

const numberFmt = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 1 });
export const formatNumber = (n: number): string => numberFmt.format(n);

/** Fracción (0 a 1) como porcentaje entero; «—» si no hay dato. */
export function formatShare(fraction: number | null): string {
  return fraction === null ? "—" : `${Math.round(fraction * 100)}%`;
}

/** «Mar 24/11» desde una clave AAAA-MM-DD (fecha local ya calculada). */
export function dayLabel(key: string): string {
  const [year, month, day] = key.split("-").map(Number);
  const weekday = WEEKDAYS[new Date(Date.UTC(year!, month! - 1, day!, 12)).getUTCDay()]!;
  return `${weekday} ${String(day).padStart(2, "0")}/${String(month).padStart(2, "0")}`;
}

/** «21 a 22 h». */
export const hourRange = (hour: number): string => `${hour} a ${hour + 1} h`;

/** Variación porcentual contra el período anterior; null si no hay base para comparar. */
export function pctChange(current: number, previous: number): number | null {
  return previous > 0 ? Math.round(((current - previous) / previous) * 1000) / 10 : null;
}

/** Variación porcentual; null (sin base de comparación) no muestra nada. */
export function percentDelta(change: number | null): Delta | null {
  if (change === null) return null;
  if (Math.abs(change) < 0.5) return { text: "= igual que antes", tone: "flat" };
  const arrow = change > 0 ? "▲" : "▼";
  return { text: `${arrow} ${formatNumber(Math.abs(Math.round(change)))}% vs período anterior`, tone: change > 0 ? "up" : "down" };
}

/** Diferencia absoluta con una unidad («más» / «menos» + sufijo). */
export function absoluteDelta(current: number | null, previous: number | null, unit: string, higherIsBetter: boolean): Delta | null {
  if (current === null || previous === null) return null;
  const diff = Math.round(current - previous);
  if (diff === 0) return { text: "= igual que antes", tone: "flat" };
  const better = higherIsBetter ? diff > 0 : diff < 0;
  return { text: `${diff > 0 ? "▲" : "▼"} ${[Math.abs(diff), unit, diff > 0 ? "más" : "menos"].filter(Boolean).join(" ")} que antes`, tone: better ? "up" : "down" };
}

/** Hora local de un instante como «HH:MM» (para las burbujas del chat). */
export function clockTime(date: Date): string {
  return new Intl.DateTimeFormat("es-AR", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "America/Argentina/Buenos_Aires" }).format(date);
}
