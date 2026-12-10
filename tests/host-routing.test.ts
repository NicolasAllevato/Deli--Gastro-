import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { hostRedirect } from "../src/lib/auth/host-routing.ts";
import { clientMailUrl } from "../src/lib/auth/client-links.ts";
import { trustedOriginsFor } from "../src/lib/data/session.ts";

const APP = "https://opsyndely.la-gambeta.com";
const PEDIDOS = "https://pedidos.la-gambeta.com";

describe("hostRedirect", () => {
  it("opsyndely y www.opsyndely: lo del personal y lo compartido no se toca", () => {
    for (const host of ["opsyndely.la-gambeta.com", "www.opsyndely.la-gambeta.com"]) {
      for (const path of ["/", "/admin/ejecutivo", "/repartidor", "/login", "/recuperar", "/restablecer", "/terminos", "/clientes", "/ingresarx"]) {
        assert.equal(hostRedirect(host, path, ""), null, `${host}${path}`);
      }
      assert.equal(hostRedirect(host, "/restablecer", "?token=t"), null);
    }
  });

  it("opsyndely: lo exclusivo del cliente va a pedidos con el mismo path y query", () => {
    for (const host of ["opsyndely.la-gambeta.com", "www.opsyndely.la-gambeta.com"]) {
      assert.deepEqual(hostRedirect(host, "/cliente", ""), { url: `${PEDIDOS}/cliente`, status: 307 });
      assert.deepEqual(hostRedirect(host, "/cliente/carrito", "?a=1"), { url: `${PEDIDOS}/cliente/carrito?a=1`, status: 307 });
      assert.deepEqual(hostRedirect(host, "/ingresar", "?confirmada=1"), { url: `${PEDIDOS}/ingresar?confirmada=1`, status: 307 });
      assert.deepEqual(hostRedirect(host, "/registro", ""), { url: `${PEDIDOS}/registro`, status: 307 });
      assert.deepEqual(hostRedirect(host, "/restablecer", "?para=cliente&token=t"), { url: `${PEDIDOS}/restablecer?para=cliente&token=t`, status: 307 });
      assert.equal(hostRedirect(host, "/recuperar", "?para=cliente")?.url, `${PEDIDOS}/recuperar?para=cliente`);
    }
  });

  it("localhost y otros hosts no redirigen lo del cliente", () => {
    for (const host of ["localhost:3000", "127.0.0.1:5178", "opsyndely.la-gambeta.com.evil.com"]) {
      assert.equal(hostRedirect(host, "/cliente", ""), null, host);
      assert.equal(hostRedirect(host, "/ingresar", ""), null, host);
    }
  });

  it("www.pedidos va con 301 a pedidos, mismo path y query", () => {
    assert.deepEqual(hostRedirect("www.pedidos.la-gambeta.com", "/cliente/pedidos", "?a=1"), {
      url: `${PEDIDOS}/cliente/pedidos?a=1`,
      status: 301,
    });
    assert.deepEqual(hostRedirect("www.pedidos.la-gambeta.com", "/", ""), { url: `${PEDIDOS}/`, status: 301 });
  });

  it("pedidos: la raíz va al portal del cliente", () => {
    assert.deepEqual(hostRedirect("pedidos.la-gambeta.com", "/", ""), { url: `${PEDIDOS}/cliente`, status: 307 });
  });

  it("pedidos: lo del personal va a la app con el mismo path", () => {
    assert.deepEqual(hostRedirect("pedidos.la-gambeta.com", "/admin/pedidos", "?x=1"), { url: `${APP}/admin/pedidos?x=1`, status: 307 });
    assert.deepEqual(hostRedirect("pedidos.la-gambeta.com", "/repartidor", ""), { url: `${APP}/repartidor`, status: 307 });
    assert.deepEqual(hostRedirect("pedidos.la-gambeta.com", "/login", "?redirectTo=%2Fadmin"), { url: `${APP}/login?redirectTo=%2Fadmin`, status: 307 });
  });

  it("pedidos sirve el portal, el acceso y las páginas públicas", () => {
    for (const path of ["/cliente", "/cliente/carrito", "/ingresar", "/registro", "/recuperar", "/restablecer", "/terminos", "/privacidad", "/cookies", "/eliminar-datos", "/aceptar-terminos", "/loginx", "/administrador"]) {
      assert.equal(hostRedirect("pedidos.la-gambeta.com", path, ""), null, path);
    }
  });

  it("ignora mayúsculas y puerto; otros hosts no se tocan", () => {
    assert.equal(hostRedirect("PEDIDOS.la-gambeta.com:443", "/", "")?.url, `${PEDIDOS}/cliente`);
    assert.equal(hostRedirect("localhost:3000", "/", ""), null);
    assert.equal(hostRedirect("pedidos.la-gambeta.com.evil.com", "/", ""), null);
  });
});

describe("trustedOriginsFor con el portal del cliente", () => {
  it("acepta los 4 hosts", () => {
    assert.deepEqual(trustedOriginsFor(APP, PEDIDOS), [APP, `https://www.opsyndely.la-gambeta.com`, PEDIDOS, `https://www.pedidos.la-gambeta.com`]);
  });

  it("sin PEDIDOS_URL quedan solo los de la app", () => {
    assert.deepEqual(trustedOriginsFor(APP, undefined), [APP, "https://www.opsyndely.la-gambeta.com"]);
  });
});

describe("clientMailUrl", () => {
  it("el link de confirmación de un cliente se abre en pedidos", () => {
    const url = `${APP}/api/auth/verify-email?token=t&callbackURL=${encodeURIComponent("/ingresar?confirmada=1")}`;
    const out = new URL(clientMailUrl(url, PEDIDOS));
    assert.equal(out.origin, PEDIDOS);
    assert.equal(out.pathname, "/api/auth/verify-email");
    assert.equal(out.searchParams.get("token"), "t");
    assert.equal(out.searchParams.get("callbackURL"), `${PEDIDOS}/ingresar?confirmada=1`);
  });

  it("el link de recuperación del cliente va a pedidos; el del personal queda en la app", () => {
    const client = `${APP}/api/auth/reset-password/tok?callbackURL=${encodeURIComponent("/restablecer?para=cliente")}`;
    assert.equal(new URL(clientMailUrl(client, PEDIDOS)).origin, PEDIDOS);
    const staff = `${APP}/api/auth/reset-password/tok?callbackURL=${encodeURIComponent("/restablecer")}`;
    assert.equal(clientMailUrl(staff, PEDIDOS), staff);
  });

  it("sin PEDIDOS_URL no cambia nada", () => {
    const url = `${APP}/api/auth/verify-email?token=t&callbackURL=${encodeURIComponent("/ingresar")}`;
    assert.equal(clientMailUrl(url, undefined), url);
  });
  it("un callback absoluto ajeno queda en el portal", () => {
    for (const cb of ["https://evil.com/ingresar?x=1", "//evil.com/ingresar"]) {
      const url = `${APP}/api/auth/verify-email?token=t&callbackURL=${encodeURIComponent(cb)}`;
      const out = new URL(clientMailUrl(url, PEDIDOS));
      assert.ok(out.searchParams.get("callbackURL")!.startsWith(`${PEDIDOS}/ingresar`));
    }
  });
});
