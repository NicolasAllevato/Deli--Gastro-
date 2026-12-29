import type { ExecTheme } from "./useExecTheme";

export interface ChartPalette {
  axis: string;
  grid: string;
  text: string;
  tooltipBg: string;
  tooltipBorder: string;
  series: readonly string[];
}

const SERIES = ["var(--app-chart-1)", "var(--app-chart-2)", "var(--app-chart-3)", "var(--app-chart-4)", "var(--app-chart-5)", "var(--app-chart-6)", "var(--app-chart-7)", "var(--app-chart-8)"];

// Los tokens cambian solos con el tema, así que una paleta sirve para los dos.
const PALETTE: ChartPalette = {
  axis: "var(--app-text-muted)",
  grid: "var(--app-border)",
  text: "var(--app-text)",
  tooltipBg: "var(--app-surface)",
  tooltipBorder: "var(--app-control-border)",
  series: SERIES,
};

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export const chartPalette = (_theme: ExecTheme): ChartPalette => PALETTE;

export function tooltipStyle(p: ChartPalette) {
  return {
    contentStyle: {
      background: p.tooltipBg,
      border: `1px solid ${p.tooltipBorder}`,
      borderRadius: 12,
      color: p.text,
      fontSize: 12,
    },
    itemStyle: { color: p.text },
    labelStyle: { color: p.text, fontWeight: 700 },
  };
}
