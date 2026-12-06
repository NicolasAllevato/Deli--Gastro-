/**
 * CSP con nonce: construcción (función pura) y que el guard de sesión solo corra en los portales.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import "./helpers/alias.ts";

const { buildCsp, generateNonce, isPrefetchRequest } = await import("../src/lib/security/csp.ts");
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

  it("el matcher no se saltea por header de prefetch (lo controla el cliente)", () => {
    const src = readFileSync(fileURLToPath(new URL("../src/proxy.ts", import.meta.url)), "utf8");
    const matcher = src.slice(src.indexOf("export const config"));
    assert.doesNotMatch(matcher, /missing/);
    assert.doesNotMatch(matcher, /prefetch/);
  });

  it("matcher: captura páginas (y /apidocs) y deja afuera api/, estáticos y archivos por extensión", async () => {
    const { config } = await import("../src/proxy.ts");
    const entry = config.matcher[0] as { source: string };
    const re = new RegExp(`^${entry.source.replace(/^\/\(/, "/(")}$`);
    for (const p of ["/", "/login", "/admin", "/admin/", "/apidocs", "/cliente/pedidos", "/descargasx"]) {
      assert.ok(re.test(p), `debería capturar ${p}`);
    }
    for (const p of ["/api/x", "/api/public/carta.pdf", "/_next/static/a.js", "/_next/image", "/descargas/a.apk", "/logo.png", "/carta.pdf", "/manifest.webmanifest", "/favicon.ico", "/robots.txt", "/sitemap.xml"]) {
      assert.ok(!re.test(p), `no debería capturar ${p}`);
    }
  });

  it("portalOf con barra final y prefijos parecidos", () => {
    assert.equal(portalOf("/admin/"), "/admin");
    assert.equal(portalOf("/administrador"), undefined);
  });

  it("isPrefetchRequest detecta los headers de prefetch", () => {
    assert.equal(isPrefetchRequest(new Headers()), false);
    assert.equal(isPrefetchRequest(new Headers({ "next-router-prefetch": "1" })), true);
    assert.equal(isPrefetchRequest(new Headers({ purpose: "prefetch" })), true);
  });

  it("prefetch a un portal sin sesión redirige igual a /login (modo demo)", async () => {
    process.env.NEXT_PUBLIC_DEMO_MODE = "true";
    const { proxy } = await import("../src/proxy.ts");
    const { NextRequest } = await import("next/server");
    for (const portal of ["/admin/ejecutivo", "/cliente", "/repartidor"]) {
      for (const headers of [{ "next-router-prefetch": "1" }, { purpose: "prefetch" }, {}] as Record<string, string>[]) {
        const res = await proxy(new NextRequest(`http://localhost${portal}`, { headers }));
        assert.equal(res.status, 307, `${portal} ${JSON.stringify(headers)}`);
        assert.match(res.headers.get("location") ?? "", /\/login\?redirectTo=/);
      }
    }
  });

  it("página pública con prefetch pasa sin redirect; sin prefetch lleva CSP con nonce", async () => {
    process.env.NEXT_PUBLIC_DEMO_MODE = "true";
    const { proxy } = await import("../src/proxy.ts");
    const { NextRequest } = await import("next/server");
    const pre = await proxy(new NextRequest("http://localhost/login", { headers: { purpose: "prefetch" } }));
    assert.equal(pre.status, 200);
    const res = await proxy(new NextRequest("http://localhost/login"));
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-security-policy") ?? "", /'nonce-[A-Za-z0-9+/=]+'/);
  });
});
