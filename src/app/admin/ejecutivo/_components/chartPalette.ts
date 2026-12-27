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

const LIGHT: ChartPalette = {
  axis: "#475569",
  grid: "#e3e8f0",
  text: "#0f172a",
  tooltipBg: "#ffffff",
  tooltipBorder: "#cbd5e1",
  series: SERIES,
};

const DARK: ChartPalette = {
  axis: "#b4c0d3",
  grid: "#26344d",
  text: "#f1f5f9",
  tooltipBg: "#151e30",
  tooltipBorder: "#33435f",
  series: SERIES,
};

export const chartPalette = (theme: ExecTheme): ChartPalette => (theme === "dark" ? DARK : LIGHT);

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
