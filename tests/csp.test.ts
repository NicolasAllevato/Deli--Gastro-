/**
 * CSP con nonce: construcción (función pura) y que el guard de sesión solo corra en los portales.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const { buildCsp, generateNonce } = await import("../src/lib/security/csp.ts");
const { portalOf } = await import("../src/lib/auth/portals.ts");

const directive = (csp: string, name: string) => csp.split("; ").find((d) => d.startsWith(`${name} `)) ?? "";

describe("buildCsp", () => {
  it("con nonce: script-src sin unsafe-inline y con strict-dynamic", () => {
    const script = directive(buildCsp({ nonce: "abc" }), "script-src");
    assert.match(script, /'nonce-abc'/);
    assert.match(script, /'strict-dynamic'/);
    assert.doesNotMatch(script, /unsafe-inline/);
    assert.doesNotMatch(script, /unsafe-eval/);
    assert.match(script, /https:\/\/challenges\.cloudflare\.com/);
    assert.match(script, /https:\/\/connect\.facebook\.net/);
  });

  it("unsafe-eval solo en desarrollo", () => {
    assert.match(directive(buildCsp({ nonce: "abc", isDev: true }), "script-src"), /'unsafe-eval'/);
  });

  it("style-src mantiene unsafe-inline (documentado)", () => {
    assert.match(directive(buildCsp({ nonce: "abc" }), "style-src"), /'unsafe-inline'/);
  });

  it("sin nonce arma la CSP estática (api y carta)", () => {
    const csp = buildCsp({});
    assert.match(directive(csp, "script-src"), /'unsafe-inline'/);
    assert.doesNotMatch(csp, /nonce-/);
  });

  it("frame-ancestors: none por defecto, self si es embebible", () => {
    assert.equal(directive(buildCsp({ nonce: "a" }), "frame-ancestors"), "frame-ancestors 'none'");
    assert.equal(directive(buildCsp({ embebible: true }), "frame-ancestors"), "frame-ancestors 'self'");
  });

  it("incluye el host de R2 solo si está definido", () => {
    assert.match(directive(buildCsp({ nonce: "a", r2Host: "r2.example.com" }), "img-src"), /https:\/\/r2\.example\.com/);
    assert.doesNotMatch(directive(buildCsp({ nonce: "a" }), "img-src"), /r2\.example\.com/);
  });

  it("mantiene el resto de las directivas", () => {
    const csp = buildCsp({ nonce: "a" });
    for (const d of ["default-src 'self'", "form-action 'self'", "base-uri 'self'", "font-src 'self'"]) {
      assert.ok(csp.split("; ").includes(d), d);
    }
  });
});

describe("generateNonce", () => {
  it("es distinto en cada llamada y base64 válido", () => {
    const a = generateNonce();
    assert.notEqual(a, generateNonce());
    assert.match(a, /^[A-Za-z0-9+/=]+$/);
  });
});

describe("guard de portales en el proxy", () => {
  it("portalOf es nulo en páginas públicas y detecta los portales", () => {
    for (const p of ["/", "/login", "/registro", "/recuperar", "/administrador", "/clientes"]) {
      assert.equal(portalOf(p), undefined, p);
    }
    assert.equal(portalOf("/admin"), "/admin");
    assert.equal(portalOf("/admin/ejecutivo"), "/admin");
    assert.equal(portalOf("/cliente/pedidos"), "/cliente");
    assert.equal(portalOf("/repartidor"), "/repartidor");
  });

  it("proxy.ts solo llama al guard dentro de if (portalOf(...)) y pone la CSP en la respuesta", () => {
    const src = readFileSync(fileURLToPath(new URL("../src/proxy.ts", import.meta.url)), "utf8");
    assert.match(src, /if \(portalOf\(req\.nextUrl\.pathname\)\) \{\s*res = isDemoMode\(\) \? demoProxy\(req, next\) : await d1Proxy\(req, next\);/);
    assert.equal(src.match(/d1Proxy\(req, next\)/g)?.length, 1);
    assert.match(src, /res\.headers\.set\("Content-Security-Policy", csp\)/);
    assert.match(src, /requestHeaders\.set\("x-nonce", nonce\)/);
  });
});
