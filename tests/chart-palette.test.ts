import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const { chartPalette } = await import("../src/app/admin/ejecutivo/_components/chartPalette.ts");
const css = readFileSync(new URL("../src/styles/theme.css", import.meta.url), "utf8");

const block = (selector: string): string => {
  const start = css.indexOf(`\n${selector} {`);
  assert.ok(start >= 0, selector);
  return css.slice(start, css.indexOf("\n}", start));
};
const value = (body: string, token: string): string => {
  const found = new RegExp(`${token}:\\s*(#[0-9a-f]{6});`, "i").exec(body);
  assert.ok(found, token);
  return found[1];
};
const luminance = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

describe("colores de las series de los gráficos", () => {
  for (const [theme, selector] of [["light", ":root"], ["dark", ':root[data-theme="dark"]']] as const) {
    it(`${theme}: ocho tokens distintos y visibles sobre la tarjeta`, () => {
      const body = block(selector);
      const { series } = chartPalette(theme);
      assert.equal(series.length, 8);
      const colors = series.map((ref) => {
        const token = /^var\((--app-chart-\d)\)$/.exec(ref);
        assert.ok(token, ref);
        return value(body, token[1]);
      });
      assert.equal(new Set(colors).size, 8);
      for (const c of colors) assert.ok(contrast(c, value(body, "--app-surface")) >= 3, `${theme} ${c}`);
    });
  }
});

const style = (name: string): string => readFileSync(new URL(`../src/styles/${name}`, import.meta.url), "utf8").replace(/\r/g, "");
const ruleBody = (file: string, selector: string): string => {
  const start = file.indexOf(`\n${selector} {`);
  assert.ok(start >= 0, selector);
  return file.slice(start, file.indexOf("\n}", start));
};

describe("series de los gráficos en el panel La Gambeta", () => {
  const panel = style("gambeta-panel.css");
  const brand = style("gambeta.css");
  const light = ruleBody(brand, '[data-portal="gambeta"]');
  const themes = [
    ["light", '[data-portal="gambeta"].gb-panel', value(light, "--gb-paper")],
    ["dark", ':root[data-theme="dark"] [data-portal="gambeta"].gb-panel', value(ruleBody(brand, ':root[data-theme="dark"] [data-portal="gambeta"]'), "--app-surface")],
  ] as const;

  for (const [theme, selector, surface] of themes) {
    it(`${theme}: ocho tokens distintos y visibles sobre la tarjeta`, () => {
      const body = ruleBody(panel, selector);
      const colors = chartPalette(theme).series.map((ref) => value(body, ref.slice("var(".length, -1)));
      assert.equal(new Set(colors).size, 8);
      for (const c of colors) assert.ok(contrast(c, surface) >= 3, `${theme} ${c}`);
    });
  }
});
