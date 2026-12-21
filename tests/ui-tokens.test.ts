// Guardas de la fase 1 del plan de UI: que no vuelvan los patrones ya eliminados.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("../src/", import.meta.url));

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

const FILES = walk(SRC);
const CODE = FILES.filter((file) => /\.(tsx?|css)$/.test(file));
const STYLES = FILES.filter((file) => /[\\/]styles[\\/].*\.css$/.test(file));

function offenders(files: readonly string[], pattern: RegExp): string[] {
  return files.flatMap((file) =>
    readFileSync(file, "utf8")
      .split("\n")
      .flatMap((line, index) => (pattern.test(line) ? [`${file.slice(SRC.length)}:${index + 1}`] : [])),
  );
}

function strip(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

describe("tokens de UI", () => {
  it("no hay text-[Npx] por debajo de 12 px (usar text-2xs)", () => {
    const small = /text-\[(\d+(?:\.\d+)?)px\]/;
    const found = CODE.filter((file) => /\.tsx?$/.test(file)).flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .flatMap((line, index) => {
          const size = Number(small.exec(line)?.[1]);
          return size < 12 ? [`${file.slice(SRC.length)}:${index + 1}`] : [];
        }),
    );
    assert.deepEqual(found, []);
  });

  it("no hay transition-all", () => {
    assert.deepEqual(offenders(CODE, /transition-all|transition:\s*all\b/), []);
  });

  it("no hay will-change permanente en los estilos", () => {
    assert.deepEqual(offenders(STYLES, /^\s*will-change\s*:/), []);
  });

  it("ninguna animación infinita anima box-shadow, left, top, width ni height", () => {
    const css = STYLES.map((file) => strip(readFileSync(file, "utf8"))).join("\n");
    const infinite = new Set<string>();
    for (const [, body] of css.matchAll(/animation\s*:([^;}]*\binfinite\b[^;}]*)[;}]/g)) {
      const name = body.split(/\s+/).filter(Boolean).find((token) => css.includes(`@keyframes ${token}`));
      if (name) infinite.add(name);
    }
    assert.ok(infinite.size > 0, "no se encontró ninguna animación infinita: el test no está midiendo nada");
    const heavy = [...infinite].filter((name) => {
      const keyframes = new RegExp(`@keyframes\\s+${name}\\s*\\{([\\s\\S]*?\\n\\})`).exec(css)?.[1] ?? "";
      return /(^|[\s;{])(box-shadow|left|top|width|height)\s*:/.test(keyframes);
    });
    assert.deepEqual(heavy, []);
  });
});
