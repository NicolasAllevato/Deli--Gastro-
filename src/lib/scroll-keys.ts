/** Teclas de desplazamiento para toda zona con scroll: la parte que no depende del DOM (ver components/ui/ScrollKeys.tsx). */

export const LINE_STEP_PX = 56;
export const PAGE_FRACTION = 0.875;
export const HORIZONTAL_STEP_PX = 80;

export type KeyAction =
  | { axis: "y"; kind: "line" | "page" | "edge"; dir: 1 | -1 }
  | { axis: "x"; kind: "line"; dir: 1 | -1 };

export interface KeyLike {
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  isComposing: boolean;
  defaultPrevented: boolean;
}

/** Qué pide la tecla; null si no es una de las que manejamos o trae un modificador, composición o ya fue atendida. */
export function keyAction(e: KeyLike): KeyAction | null {
  if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return null;
  switch (e.key) {
    case "ArrowDown": return { axis: "y", kind: "line", dir: 1 };
    case "ArrowUp": return { axis: "y", kind: "line", dir: -1 };
    case "PageDown": return { axis: "y", kind: "page", dir: 1 };
    case "PageUp": return { axis: "y", kind: "page", dir: -1 };
    case "End": return { axis: "y", kind: "edge", dir: 1 };
    case "Home": return { axis: "y", kind: "edge", dir: -1 };
    case "ArrowRight": return { axis: "x", kind: "line", dir: 1 };
    case "ArrowLeft": return { axis: "x", kind: "line", dir: -1 };
    default: return null;
  }
}

export interface FieldInfo {
  tag: string;
  type: string;
  editable: boolean;
  /** Tiene `list` o `aria-controls`, o es un combobox: el navegador usa las flechas para las opciones. */
  popup: boolean;
}

/** Inputs que usan las flechas para su propio valor. */
const OWN_ARROWS = new Set(["number", "range", "date", "time", "datetime-local", "month", "week", "radio", "color"]);
/** Una sola línea: ArrowUp/Down y PageUp/Down mueven la página, pero Home/End y las flechas laterales son del cursor. */
const SINGLE_LINE = new Set(["text", "search", "email", "tel", "password", "url", ""]);

export type FieldMode = "block" | "vertical" | "free";

/** `block`: no tocar nada; `vertical`: solo flechas arriba/abajo y páginas; `free`: todo. */
export function fieldMode(info: FieldInfo | null): FieldMode {
  if (!info) return "free";
  if (info.editable || info.popup) return "block";
  if (info.tag === "textarea" || info.tag === "select" || info.tag === "video" || info.tag === "audio") return "block";
  if (info.tag !== "input") return "free";
  if (OWN_ARROWS.has(info.type)) return "block";
  return SINGLE_LINE.has(info.type) ? "vertical" : "free";
}

/** ¿La acción está permitida con el foco en un campo de este modo? */
export function allowedInField(mode: FieldMode, action: KeyAction): boolean {
  if (mode === "free") return true;
  if (mode === "block" || action.axis === "x") return false;
  return action.kind !== "edge";
}

/** Roles y contenedores cuyo manejo de flechas es propio. */
export const BLOCKING_SELECTOR = [
  "tablist", "listbox", "menu", "menubar", "slider", "radiogroup", "combobox", "grid", "treegrid", "tree", "spinbutton",
].map((r) => `[role="${r}"]`).concat(".leaflet-container").join(",");

export interface AxisMetrics {
  pos: number;
  size: number;
  view: number;
}

const maxPos = (m: AxisMetrics): number => Math.max(0, m.size - m.view);

/** Posición final tras la acción, dentro de los bordes. `base` permite encadenar teclazos mientras una animación sigue en curso. */
export function targetPosition(action: KeyAction, m: AxisMetrics, base: number = m.pos): number {
  const max = maxPos(m);
  const clamp = (n: number) => Math.min(max, Math.max(0, n));
  if (action.axis === "x") return clamp(base + action.dir * HORIZONTAL_STEP_PX);
  if (action.kind === "edge") return action.dir === 1 ? max : 0;
  const step = action.kind === "page" ? Math.max(LINE_STEP_PX, Math.round(m.view * PAGE_FRACTION)) : LINE_STEP_PX;
  return clamp(base + action.dir * step);
}

export interface Zone<T> {
  ref: T;
  metrics: AxisMetrics;
  /** Posición de partida si hay un desplazamiento suave a medias. */
  base?: number;
}

/** La primera zona de la cadena (de adentro hacia afuera) que de verdad se movería, con su destino. */
export function pickZone<T>(chain: readonly Zone<T>[], action: KeyAction): { zone: Zone<T>; to: number } | null {
  for (const zone of chain) {
    const to = targetPosition(action, zone.metrics, zone.base ?? zone.metrics.pos);
    if (Math.abs(to - zone.metrics.pos) >= 1) return { zone, to };
  }
  return null;
}

/** Hay desborde real en el eje (más de un píxel de margen por redondeos). */
export const hasOverflow = (m: AxisMetrics): boolean => m.size - m.view > 1;

export const isScrollableStyle = (overflow: string): boolean => /^(auto|scroll|overlay)$/.test(overflow);
