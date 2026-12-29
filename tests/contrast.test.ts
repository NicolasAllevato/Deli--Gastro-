// Contraste WCAG 2.x de los tokens de color en los dos temas, a partir del CSS real (sin dependencias).
//
//   npm test                                  -> los fallos conocidos salen como "todo" (exit 0)
//   CONTRAST_STRICT=1 node --test tests/contrast.test.ts  -> sin "todo": los fallos conocidos fallan
//
// Casos: sección 2.4 de docs/plan-frontera-ui.md. Cuando un token se arregla hay que borrar su `known`.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";

const TEXT = 4.5;
const UI = 3;

type Rgba = readonly [number, number, number, number];
type Theme = "light" | "dark" | "gambeta-light" | "gambeta-dark" | "panel-light" | "panel-dark";
type Tokens = Readonly<Record<string, string>>;

function readCss(): string {
  const appDir = new URL("../src/app/", import.meta.url);
  const stylesDir = new URL("../src/styles/", import.meta.url);
  // La fase 0.5 del plan parte globals.css en src/styles/*.css: el test sirve antes y después.
  const partials = existsSync(stylesDir)
    ? readdirSync(stylesDir)
        .filter((name) => name.endsWith(".css"))
        .sort()
        .map((name) => readFileSync(new URL(name, stylesDir), "utf8"))
    : [];
  return [readFileSync(new URL("globals.css", appDir), "utf8"), ...partials]
    .join("\n")
    .replace(/\/\*[\s\S]*?\*\//g, "");
}

const CSS = readCss();

function declarations(body: string): Record<string, string> {
  return Object.fromEntries(
    body
      .split(";")
      .map((line) => line.trim())
      .filter((line) => line.includes(":"))
      .map((line) => {
        const colon = line.indexOf(":");
        return [line.slice(0, colon).trim(), line.slice(colon + 1).trim()];
      }),
  );
}

function blocks(selectorPattern: string): Record<string, string> {
  const pattern = new RegExp(`^[ \\t]*${selectorPattern}\\s*\\{([^}]*)\\}`, "gm");
  return [...CSS.matchAll(pattern)].reduce<Record<string, string>>(
    (merged, match) => ({ ...merged, ...declarations(match[1]) }),
    {},
  );
}

const LIGHT: Tokens = { ...blocks("@theme(?:\\s+[a-z]+)?"), ...blocks(":root") };
const DARK: Tokens = { ...LIGHT, ...blocks(':root\\[data-theme="dark"\\]') };
// Portal del cliente (identidad La Gambeta): redefine los tokens en [data-portal="gambeta"], claro y oscuro.
const GAMBETA_LIGHT: Tokens = { ...LIGHT, ...blocks('\\[data-portal="gambeta"\\]') };
const GAMBETA_DARK: Tokens = {
  ...GAMBETA_LIGHT,
  ...blocks(':root\\[data-theme="dark"\\] \\[data-portal="gambeta"\\]'),
};
// Panel de administración: el portal más los tokens de .gb-panel (gambeta-panel.css).
const PANEL_LIGHT_BLOCK = blocks('\\[data-portal="gambeta"\\]\\.gb-panel');
const PANEL_LIGHT: Tokens = { ...GAMBETA_LIGHT, ...PANEL_LIGHT_BLOCK };
const PANEL_DARK: Tokens = {
  ...GAMBETA_DARK,
  ...PANEL_LIGHT_BLOCK,
  ...blocks(':root\\[data-theme="dark"\\] \\[data-portal="gambeta"\\]\\.gb-panel'),
};
const TOKENS: Record<Theme, Tokens> = {
  light: LIGHT,
  dark: DARK,
  "gambeta-light": GAMBETA_LIGHT,
  "gambeta-dark": GAMBETA_DARK,
  "panel-light": PANEL_LIGHT,
  "panel-dark": PANEL_DARK,
};

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Valor de una propiedad en la regla CSS con ese selector exacto. */
function ruleValue(selector: string, property: string): string {
  const value = blocks(escapeRegExp(selector))[property];
  assert.ok(value, `No se encontró ${property} en la regla ${selector}`);
  return value;
}

function parseColor(value: string): Rgba {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
  if (hex) {
    const digits = hex[1].length === 3 ? [...hex[1]].map((c) => c + c).join("") : hex[1];
    const channel = (start: number) => Number.parseInt(digits.slice(start, start + 2), 16);
    return [channel(0), channel(2), channel(4), 1];
  }
  const rgb = /^rgba?\(([^)]+)\)$/i.exec(value);
  if (rgb) {
    const [r, g, b, a = 1] = rgb[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    return [r, g, b, a];
  }
  throw new Error(`Color no soportado por el test: ${value}`);
}

function resolve(value: string, theme: Theme): string {
  if (value.startsWith("--")) {
    const token = TOKENS[theme][value];
    assert.ok(token, `Token inexistente en el tema ${theme}: ${value}`);
    return resolve(token, theme);
  }
  const reference = /^var\((--[\w-]+)(?:,[^)]*)?\)$/.exec(value);
  return reference ? resolve(reference[1], theme) : value;
}

function composite(top: Rgba, under: Rgba): Rgba {
  const alpha = top[3];
  const mix = (index: 0 | 1 | 2) => top[index] * alpha + under[index] * (1 - alpha);
  return [mix(0), mix(1), mix(2), 1];
}

function luminance([r, g, b]: Rgba): number {
  const linear = (channel: number) => {
    const c = channel / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function ratio(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

interface Pair {
  readonly name: string;
  readonly theme: Theme;
  /** Token (`--x`) o color literal. Si es translúcido se compone sobre `bg`. */
  readonly fg: string;
  /** Token (`--x`) o color literal. Si es translúcido se compone sobre `over`. */
  readonly bg: string;
  readonly over?: string;
  readonly min: number;
  /** Fallo conocido de la línea base: se reporta como "todo". Borrarlo al arreglar el token. */
  readonly known?: string;
}

function measure(pair: Pair): number {
  const base = parseColor(resolve(pair.over ?? pair.bg, pair.theme));
  const bg = composite(parseColor(resolve(pair.bg, pair.theme)), base);
  const fg = composite(parseColor(resolve(pair.fg, pair.theme)), bg);
  return ratio(fg, bg);
}

const GRAY_300 = ruleValue(".text-gray-300", "color");
const BUTTON = ruleValue(".btn-glow", "background");
const SHEEN_GRADIENT = ruleValue(".btn-glow:hover:not(:disabled)", "background");
const SHEEN_MIDPOINT = /(#[0-9a-f]{6})\s+50%/i.exec(SHEEN_GRADIENT)?.[1] ?? "";
const WHITE = "#ffffff";
const OLIVE_TEXT = blocks("\\.text-brand-olive,\\s*\\.text-brand-orange,\\s*\\.text-brand-olive-hover")["color"];

const BADGES = ["green", "red", "blue", "orange", "yellow"] as const;

const PAIRS: readonly Pair[] = [
  // Tema claro. El borde de tarjeta (--app-border) es decorativo: SC 1.4.11 solo exige 3:1 a los controles.
  { name: "--app-text sobre bg", theme: "light", fg: "--app-text", bg: "--app-bg", min: TEXT },
  { name: "--app-text-muted sobre surface", theme: "light", fg: "--app-text-muted", bg: "--app-surface", min: TEXT },
  { name: "--app-text-muted sobre inset", theme: "light", fg: "--app-text-muted", bg: "--app-inset", min: TEXT },
  { name: "--app-text-subtle sobre inset", theme: "light", fg: "--app-text-subtle", bg: "--app-inset", min: TEXT },
  { name: "--app-text-faint sobre surface", theme: "light", fg: "--app-text-faint", bg: "--app-surface", min: TEXT },
  { name: "--app-text-faint sobre bg", theme: "light", fg: "--app-text-faint", bg: "--app-bg", min: TEXT },
  { name: "--app-text-faint sobre inset", theme: "light", fg: "--app-text-faint", bg: "--app-inset", min: TEXT },
  { name: ".text-gray-300 sobre surface", theme: "light", fg: GRAY_300, bg: "--app-surface", min: TEXT },
  { name: "--color-text-disabled sobre surface (inactivo, exento de AA; piso del proyecto 3:1)", theme: "light", fg: "--color-text-disabled", bg: "--app-surface", min: UI },
  { name: "brand-olive como texto (regla efectiva de theme-remap) sobre inset", theme: "light", fg: OLIVE_TEXT, bg: "--app-inset", min: TEXT },
  { name: "--app-accent-text sobre inset", theme: "light", fg: "--app-accent-text", bg: "--app-inset", min: TEXT },
  { name: "brand-gold como texto sobre bg", theme: "light", fg: "--color-brand-gold", bg: "--app-bg", min: TEXT },
  { name: "brand-gold como texto sobre surface", theme: "light", fg: "--color-brand-gold", bg: "--app-surface", min: TEXT },
  { name: "--color-outline sobre surface", theme: "light", fg: "--color-outline", bg: "--app-surface", min: UI },
  { name: "--app-control-border sobre surface", theme: "light", fg: "--app-control-border", bg: "--app-surface", min: UI },
  { name: "--app-control-border sobre inset", theme: "light", fg: "--app-control-border", bg: "--app-inset", min: UI },
  { name: "blanco sobre .btn-glow", theme: "light", fg: WHITE, bg: BUTTON, min: TEXT },
  { name: "blanco en el punto medio del sheen", theme: "light", fg: WHITE, bg: SHEEN_MIDPOINT, min: TEXT },
  // Tema oscuro
  { name: "--app-text sobre surface", theme: "dark", fg: "--app-text", bg: "--app-surface", min: TEXT },
  { name: "--app-text-subtle sobre surface", theme: "dark", fg: "--app-text-subtle", bg: "--app-surface", min: TEXT },
  { name: "--app-text-subtle sobre inset", theme: "dark", fg: "--app-text-subtle", bg: "--app-inset", min: TEXT },
  { name: "--app-text-faint sobre surface", theme: "dark", fg: "--app-text-faint", bg: "--app-surface", min: TEXT },
  { name: "--app-text-faint sobre bg", theme: "dark", fg: "--app-text-faint", bg: "--app-bg", min: TEXT },
  { name: "--color-outline sobre surface", theme: "dark", fg: "--color-outline", bg: "--app-surface", min: UI },
  { name: "--app-control-border sobre surface", theme: "dark", fg: "--app-control-border", bg: "--app-surface", min: UI },
  { name: "--app-control-border sobre inset", theme: "dark", fg: "--app-control-border", bg: "--app-inset", min: UI },
  { name: "--app-accent-text sobre surface", theme: "dark", fg: "--app-accent-text", bg: "--app-surface", min: TEXT },
  { name: "blanco sobre .btn-glow", theme: "dark", fg: WHITE, bg: BUTTON, min: TEXT },
  { name: "blanco en el punto medio del sheen", theme: "dark", fg: WHITE, bg: SHEEN_MIDPOINT, min: TEXT },
  // Badges
  ...BADGES.map((tone): Pair => ({
    name: `.badge-${tone}`,
    theme: "light",
    fg: ruleValue(`.badge-${tone}`, "color"),
    bg: ruleValue(`.badge-${tone}`, "background"),
    min: TEXT,
  })),
  ...BADGES.map((tone): Pair => ({
    name: `.badge-${tone} sobre surface`,
    theme: "dark",
    fg: ruleValue(`:root[data-theme="dark"] .badge-${tone}`, "color"),
    bg: ruleValue(`:root[data-theme="dark"] .badge-${tone}`, "background"),
    over: "--app-surface",
    min: TEXT,
  })),
];

const GAMBETA_PAIRS: readonly Pair[] = (["gambeta-light", "gambeta-dark"] as const).flatMap((theme): Pair[] => [
  { name: "--app-text sobre bg", theme, fg: "--app-text", bg: "--app-bg", min: TEXT },
  { name: "--app-text sobre surface", theme, fg: "--app-text", bg: "--app-surface", min: TEXT },
  { name: "--app-text-muted sobre surface", theme, fg: "--app-text-muted", bg: "--app-surface", min: TEXT },
  { name: "--app-text-muted sobre inset", theme, fg: "--app-text-muted", bg: "--app-inset", min: TEXT },
  { name: "--app-text-subtle sobre surface", theme, fg: "--app-text-subtle", bg: "--app-surface", min: TEXT },
  { name: "--app-text-subtle sobre inset", theme, fg: "--app-text-subtle", bg: "--app-inset", min: TEXT },
  { name: "--app-text-faint sobre surface", theme, fg: "--app-text-faint", bg: "--app-surface", min: TEXT },
  { name: "--app-text-faint sobre bg", theme, fg: "--app-text-faint", bg: "--app-bg", min: TEXT },
  { name: "--app-text-faint sobre inset", theme, fg: "--app-text-faint", bg: "--app-inset", min: TEXT },
  { name: "--app-accent-text sobre surface", theme, fg: "--app-accent-text", bg: "--app-surface", min: TEXT },
  { name: "--app-accent-text sobre inset", theme, fg: "--app-accent-text", bg: "--app-inset", min: TEXT },
  { name: "precio (--gb-price) sobre surface", theme, fg: "--gb-price", bg: "--app-surface", min: TEXT },
  { name: "precio (--gb-price) sobre bg", theme, fg: "--gb-price", bg: "--app-bg", min: TEXT },
  { name: "texto del botón primario en el medio del degradé", theme, fg: "--gb-on-primary", bg: "--gb-btn-mid", min: TEXT },
  { name: "texto del botón primario en el pie del degradé", theme, fg: "--gb-on-primary", bg: "--gb-btn-bottom", min: TEXT },
  { name: "texto del botón ghost", theme, fg: "--app-text", bg: "--gb-ghost-mid", min: TEXT },
  { name: "texto blanco sobre fondo de marca (bg-brand-orange)", theme, fg: "#ffffff", bg: "--color-brand-orange", min: TEXT },
  { name: "borde de tarjeta (--gb-line) sobre surface", theme, fg: "--gb-line", bg: "--app-surface", min: UI },
  { name: "--app-border efectivo sobre surface", theme, fg: "--app-border", bg: "--app-surface", min: UI },
  { name: "texto de campo sobre su fondo", theme, fg: "--app-text", bg: "--gb-field-bg", min: TEXT },
  { name: "placeholder sobre campo", theme, fg: "--app-text-subtle", bg: "--gb-field-bg", min: TEXT },
  { name: "borde de campo sobre su fondo", theme, fg: "--gb-line", bg: "--gb-field-bg", min: UI },
  { name: "anillo de foco del campo sobre surface", theme, fg: "--gb-focus-ring", bg: "--app-surface", min: UI },
  { name: "mensaje de error sobre su fondo", theme, fg: "--app-bad", bg: "--gb-alert-bg", min: TEXT },
  { name: "texto del pie sobre tinta", theme, fg: "--gb-footer-text", bg: "--gb-footer-bg", min: TEXT },
  { name: "texto secundario del pie sobre tinta", theme, fg: "--gb-footer-muted", bg: "--gb-footer-bg", min: TEXT },
  { name: "títulos dorados del pie sobre tinta", theme, fg: "--gb-gold", bg: "--gb-footer-bg", min: TEXT },
  { name: "anillo de foco sobre bg", theme, fg: "--app-focus", bg: "--app-bg", min: UI },
  { name: "anillo de foco sobre surface", theme, fg: "--app-focus", bg: "--app-surface", min: UI },
]);

const PANEL_PAIRS: readonly Pair[] = (["panel-light", "panel-dark"] as const).flatMap((theme): Pair[] => [
  { name: "--app-control-border sobre surface", theme, fg: "--app-control-border", bg: "--app-surface", min: UI },
  { name: "--app-control-border sobre inset", theme, fg: "--app-control-border", bg: "--app-inset", min: UI },
  { name: "--app-control-border sobre campo", theme, fg: "--app-control-border", bg: "--gb-field-bg", min: UI },
  ...["--gb-ghost-top", "--gb-ghost-mid", "--gb-ghost-bottom"].map((bg): Pair => ({
    name: `texto del botón secundario sobre ${bg}`, theme, fg: "--app-btn-secondary", bg, min: TEXT,
  })),
  { name: "texto activo sobre --gb-btn-mid", theme, fg: "--gb-on-primary", bg: "--gb-btn-mid", min: TEXT },
  { name: "texto activo sobre --gb-btn-bottom", theme, fg: "--gb-on-primary", bg: "--gb-btn-bottom", min: TEXT },
  ...["--gb-danger-top", "--gb-danger-mid", "--gb-danger-bottom"].map((bg): Pair => ({
    name: `texto del botón de peligro sobre ${bg}`, theme, fg: "--gb-danger-text", bg, min: TEXT,
  })),
  { name: "manija de scroll sobre su pista", theme, fg: "--gb-scroll-thumb", bg: "--gb-scroll-track", min: UI },
  { name: "manija de scroll en hover sobre su pista", theme, fg: "--gb-scroll-thumb-hover", bg: "--gb-scroll-track", min: UI },
  { name: "verde de marca (finalizados, activo) sobre surface", theme, fg: "--color-brand-green", bg: "--app-surface", min: UI },
  ...(["prep", "route"] as const).flatMap((action) =>
    ["top", "mid", "bottom"].map((stop): Pair => ({
      name: `texto de la acción ${action} sobre --gb-${action}-${stop}`, theme, fg: `--gb-${action}-text`, bg: `--gb-${action}-${stop}`, min: TEXT,
    })),
  ),
  { name: "perilla encendida sobre su pista", theme, fg: "--gb-on-primary", bg: "--gb-btn-mid", min: UI },
  { name: "perilla apagada sobre su pista", theme, fg: "--app-control-border", bg: "--app-inset", min: UI },
  { name: "texto de acento sobre el velo de hover", theme, fg: "--app-accent-text", bg: "--gb-hover-veil", over: "--app-surface", min: TEXT },
]);

const strict = Boolean(process.env.CONTRAST_STRICT);

describe("fórmula de contraste", () => {
  it("negro sobre blanco da 21:1", () => {
    assert.equal(ratio(parseColor("#000"), parseColor("#fff")), 21);
  });

  it("compone rgba sobre el fondo", () => {
    assert.deepEqual(composite(parseColor("rgba(0, 0, 0, 0.5)"), parseColor("#ffffff")), [127.5, 127.5, 127.5, 1]);
  });
});

for (const theme of ["light", "dark", "gambeta-light", "gambeta-dark", "panel-light", "panel-dark"] as const) {
  describe(`contraste WCAG, tema ${theme}`, () => {
    for (const pair of [...PAIRS, ...GAMBETA_PAIRS, ...PANEL_PAIRS].filter((p) => p.theme === theme)) {
      const todo = pair.known && !strict ? { todo: pair.known } : {};
      it(`${pair.name} >= ${pair.min}:1`, todo, () => {
        const measured = measure(pair);
        // Sin redondear: WCAG no admite redondear hacia arriba para llegar al mínimo.
        assert.ok(measured >= pair.min, `${pair.name}: ${measured.toFixed(2)}:1 (mínimo ${pair.min}:1)`);
      });
    }
  });
}
