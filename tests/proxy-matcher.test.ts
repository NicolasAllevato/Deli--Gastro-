/** El matcher del proxy: los archivos por extensión salen, salvo bajo los portales (ahí manda el guard de sesión). */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../src/proxy.ts", import.meta.url), "utf8");
const literal = /source:\s*("(?:[^"\\]|\\.)*")/.exec(src)?.[1];
assert.ok(literal, "no se encontró el source del matcher");
const re = new RegExp(`^${JSON.parse(literal)}$`);
const pasaPorProxy = (path: string) => re.test(path);

describe("matcher del proxy", () => {
  for (const p of ["/admin/pedidos/x.pdf", "/cliente/a.png", "/repartidor/m.txt", "/admin/ejecutivo", "/login", "/"]) {
    it(`${p} pasa por el proxy`, () => assert.equal(pasaPorProxy(p), true));
  }
  // Comportamiento actual, documentado: "//admin/x.png" y "/ADMIN/x.png" quedan fuera del matcher. No es un hueco:
  // Next normaliza "//" con un 308 a la ruta limpia (que sí pasa por el proxy) y las rutas distinguen mayúsculas,
  // así que "/ADMIN/..." no existe como página.
  for (const p of ["//admin/x.png", "/ADMIN/x.png"]) {
    it(`${p} queda fuera del matcher (Next normaliza // y distingue mayúsculas)`, () => assert.equal(pasaPorProxy(p), false));
  }
  for (const p of ["/carta.pdf", "/icon.png", "/manifest.webmanifest", "/descargas/app.apk", "/_next/static/x.js", "/_next/image", "/api/x"]) {
    it(`${p} queda excluido`, () => assert.equal(pasaPorProxy(p), false));
  }
});
