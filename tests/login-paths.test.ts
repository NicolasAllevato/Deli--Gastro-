import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { clientRedirectTarget, legacyConfirmedRedirect, resetRedirectFor, loginPathFor, personalRedirectTarget, staffRedirectTarget } from "../src/lib/auth/login-paths.ts";

describe("loginPathFor", () => {
  it("manda a /ingresar solo las rutas del portal cliente", () => {
    for (const p of ["/cliente", "/cliente/pedidos", "/cliente/pago/abc"]) assert.equal(loginPathFor(p, false), "/ingresar", p);
  });
  it("el resto va a /login", () => {
    assert.equal(loginPathFor("/cliente/pedidos", false), "/ingresar");
    for (const p of ["/admin", "/admin/tablero", "/repartidor", "/clientes", "/clienteX", "/", "", null, undefined])
      assert.equal(loginPathFor(p, false), "/login", String(p));
  });
});

describe("clientRedirectTarget", () => {
  it("sin destino o con destino ajeno al portal cliente vuelve a /cliente", () => {
    for (const r of [null, undefined, "", "/admin/ejecutivo", "/repartidor", "/", "/clientes"])
      assert.equal(clientRedirectTarget(r), "/cliente", String(r));
  });
  it("respeta rutas internas del portal cliente, con query", () => {
    assert.equal(clientRedirectTarget("/cliente/pedidos"), "/cliente/pedidos");
    assert.equal(clientRedirectTarget("/cliente?x=1"), "/cliente?x=1");
  });
  it("rechaza open redirects", () => {
    for (const r of ["//evil.com", "https://evil.com/cliente", "/cliente/" + String.fromCharCode(92) + "evil", "/%5Cevil.com", "/cliente" + String.fromCharCode(10) + "/x", "http://x/cliente"])
      assert.equal(clientRedirectTarget(r), "/cliente", r);
  });
});

describe("staffRedirectTarget", () => {
  it("conserva el comportamiento de /login", () => {
    assert.equal(staffRedirectTarget(null), "/admin/ejecutivo");
    assert.equal(staffRedirectTarget("/repartidor"), "/repartidor");
    assert.equal(staffRedirectTarget("/admin/pedidos"), "/admin/pedidos");
    assert.equal(staffRedirectTarget("//evil.com"), "/admin/ejecutivo");
    assert.equal(staffRedirectTarget("https://evil.com"), "/admin/ejecutivo");
    assert.equal(staffRedirectTarget("/"), "/");
  });
});

describe("legacyConfirmedRedirect", () => {
  it("lleva /login?confirmada=1 a /ingresar", () => {
    assert.equal(legacyConfirmedRedirect("/login", new URLSearchParams("confirmada=1")), "/ingresar?confirmada=1");
  });
  it("no toca el resto", () => {
    assert.equal(legacyConfirmedRedirect("/login", new URLSearchParams("")), null);
    assert.equal(legacyConfirmedRedirect("/login", new URLSearchParams("confirmada=0")), null);
    assert.equal(legacyConfirmedRedirect("/ingresar", new URLSearchParams("confirmada=1")), null);
  });
});

describe("loginPathFor en demo", () => {
  it("siempre /login", () => {
    assert.equal(loginPathFor("/cliente/pedidos", true), "/login");
  });
});

describe("resetRedirectFor", () => {
  it("el cliente vuelve a /ingresar; personal, repartidor y cuenta inexistente no", () => {
    assert.equal(resetRedirectFor({ role: "cliente" }), "/restablecer?para=cliente");
    assert.equal(resetRedirectFor({}), "/restablecer?para=cliente");
    assert.equal(resetRedirectFor({ role: "admin" }), "/restablecer");
    assert.equal(resetRedirectFor({ role: "repartidor" }), "/restablecer");
    assert.equal(resetRedirectFor({ role: "cliente", staff_role: "cajero" }), "/restablecer");
    assert.equal(resetRedirectFor(null), "/restablecer");
  });
});

describe("personalRedirectTarget", () => {
  it("la pestaña Personal no usa el destino del repartidor", () => {
    assert.equal(personalRedirectTarget("/repartidor"), "/admin/ejecutivo");
    assert.equal(personalRedirectTarget("/repartidor/entregas?x=1"), "/admin/ejecutivo");
  });
  it("respeta los destinos del admin", () => {
    assert.equal(personalRedirectTarget("/admin/pedidos"), "/admin/pedidos");
  });
});
