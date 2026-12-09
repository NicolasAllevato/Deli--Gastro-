import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openSessionNotice, portalDenialLogin, roleServesDestination, wrongAccountError } from "../src/lib/auth/portal-access.ts";

describe("roleServesDestination", () => {
  it("cada rol sirve solo a su portal", () => {
    assert.equal(roleServesDestination("admin", "/admin/ejecutivo"), true);
    assert.equal(roleServesDestination("cliente", "/cliente/pedidos"), true);
    assert.equal(roleServesDestination("repartidor", "/repartidor"), true);
    for (const [role, dest] of [
      ["cliente", "/admin"], ["cliente", "/repartidor"], ["repartidor", "/admin/tablero"],
      ["repartidor", "/cliente"], ["admin", "/repartidor"], ["admin", "/cliente"],
    ] as const) assert.equal(roleServesDestination(role, dest), false, `${role} ${dest}`);
  });
  it("ignora query y hash, y las rutas públicas sirven a todos", () => {
    assert.equal(roleServesDestination("cliente", "/admin?x=1"), false);
    assert.equal(roleServesDestination("admin", "/admin#a"), true);
    for (const role of ["admin", "cliente", "repartidor"] as const) assert.equal(roleServesDestination(role, "/login"), true);
  });
});

describe("portalDenialLogin", () => {
  it("devuelve null cuando el rol sirve", () => {
    for (const demo of [true, false]) {
      assert.equal(portalDenialLogin("admin", "/admin/tablero", demo), null);
      assert.equal(portalDenialLogin("cliente", "/cliente", demo), null);
      assert.equal(portalDenialLogin("repartidor", "/repartidor", demo), null);
    }
  });
  it("sin demo, cada portal va a su login", () => {
    assert.equal(portalDenialLogin("cliente", "/admin", false), "/login");
    assert.equal(portalDenialLogin("repartidor", "/admin", false), "/login");
    assert.equal(portalDenialLogin("admin", "/repartidor", false), "/login");
    assert.equal(portalDenialLogin("admin", "/cliente/pedidos", false), "/ingresar");
    assert.equal(portalDenialLogin("repartidor", "/cliente", false), "/ingresar");
  });
  it("en demo todo va a /login", () => {
    assert.equal(portalDenialLogin("admin", "/cliente", true), "/login");
    assert.equal(portalDenialLogin("cliente", "/admin", true), "/login");
  });
});

describe("wrongAccountError", () => {
  it("es null si el rol sirve", () => {
    assert.equal(wrongAccountError("admin", "/admin/ejecutivo"), null);
    assert.equal(wrongAccountError("cliente", "/cliente"), null);
  });
  it("cliente en el login del personal apunta a /ingresar", () => {
    const e = wrongAccountError("cliente", "/admin/ejecutivo");
    assert.equal(e?.message, "Esta cuenta es de cliente. Para hacer pedidos entrá por “Hacer pedido”.");
    assert.equal(e?.link?.href, "/ingresar");
  });
  it("personal o repartidor en /ingresar apunta a /login", () => {
    for (const role of ["admin", "repartidor"] as const) {
      const e = wrongAccountError(role, "/cliente");
      assert.equal(e?.message, "Esta cuenta es del personal. Entrá por “Personal / Admin”.");
      assert.equal(e?.link?.href, "/login");
    }
  });
  it("repartidor en el login del personal y admin al reparto, sin link", () => {
    assert.match(wrongAccountError("repartidor", "/admin")?.message ?? "", /repartidor/);
    assert.match(wrongAccountError("admin", "/repartidor")?.message ?? "", /reparto/);
    assert.equal(wrongAccountError("repartidor", "/admin")?.link, undefined);
  });
});

describe("openSessionNotice", () => {
  it("avisa quién tiene la sesión y qué hacer", () => {
    assert.equal(
      openSessionNotice("cliente", "Ana", "/admin/ejecutivo"),
      "Tenés abierta la sesión de Ana (cliente). Para entrar como personal, cerrá esa sesión o ingresá con otra cuenta.",
    );
    assert.match(openSessionNotice("admin", "a@b.com", "/cliente") ?? "", /\(personal\).*como cliente/);
    assert.match(openSessionNotice("admin", "a@b.com", "/repartidor") ?? "", /como repartidor/);
  });
  it("es null si la sesión sirve", () => {
    assert.equal(openSessionNotice("admin", "x", "/admin"), null);
  });
});
