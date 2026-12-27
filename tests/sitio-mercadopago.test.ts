/** Mercado Pago en los «Datos del local» del sitio: solo aparece si está activo y hay con qué cobrar. */
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import "./helpers/alias.ts";

const { businessPatchFrom, diffBusiness, businessFieldLabels, publishBusiness, SITE_BUSINESS_KEYS } = await import("../src/lib/gambeta/business.ts");
const { createGambetaClient } = await import("../src/lib/gambeta/client.ts");
const { mpReadyStrict } = await import("../src/lib/payments/mp-settings.ts");

const off = { medios_pago: { efectivo: true, mercado_pago: false } };
const on = { medios_pago: { efectivo: true, mercado_pago: true } };
const mp = (config: Record<string, unknown>, ready?: boolean) => businessPatchFrom(config, undefined, ready).mercadopago_enabled;

function site(initial: Record<string, unknown>) {
  let current = { ...initial };
  const puts: Array<Record<string, unknown>> = [];
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      puts.push(body);
      current = { ...current, ...body };
    }
    return new Response(JSON.stringify({ success: true, data: current }), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { client: createGambetaClient({ apiKey: "lg_clave_de_prueba", fetchImpl }), puts };
}

const source = (config: Record<string, unknown>, ready: () => Promise<boolean>) => ({
  readConfig: async () => config, readWhatsappNumber: async () => null, readMercadoPagoReady: ready,
});

describe("mercadopago_enabled en el pedido de publicación", () => {
  it("apagado: false aunque haya credenciales", () => assert.equal(mp(off, true), false));
  it("activo sin credenciales: false", () => assert.equal(mp(on, false), false));
  it("activo con credenciales: true (sin ajuste guardado cuenta como activo, igual que el checkout)", () => {
    assert.equal(mp(on, true), true);
    assert.equal(mp({}, true), true);
  });
  it("sin saber si hay credenciales no se manda", () => {
    assert.ok(!("mercadopago_enabled" in businessPatchFrom(on)));
    assert.ok(!("mercadopago_enabled" in businessPatchFrom(off)));
  });
  it("los medios de pago cuentan como datos del local", () => assert.ok(SITE_BUSINESS_KEYS.has("medios_pago")));
});

describe("comparación con el sitio", () => {
  it("0/1 y booleanos valen lo mismo", () => {
    for (const current of [false, 0]) {
      assert.ok(!("mercadopago_enabled" in diffBusiness({ mercadopago_enabled: false }, { mercadopago_enabled: current })));
      assert.deepEqual(diffBusiness({ mercadopago_enabled: true }, { mercadopago_enabled: current }), { mercadopago_enabled: true });
    }
    for (const current of [true, 1]) {
      assert.deepEqual(diffBusiness({ mercadopago_enabled: true }, { mercadopago_enabled: current }), {});
      assert.deepEqual(diffBusiness({ mercadopago_enabled: false }, { mercadopago_enabled: current }), { mercadopago_enabled: false });
    }
  });
  it("un sitio que todavía no tiene el campo no recibe nada", () => {
    assert.deepEqual(diffBusiness({ mercadopago_enabled: true }, {}), {});
  });
  it("tiene etiqueta en palabras", () => assert.deepEqual(businessFieldLabels({ mercadopago_enabled: true }), ["Mercado Pago"]));
});

describe("publicación", () => {
  it("publica el cambio una vez y después no vuelve a publicar", async () => {
    const s = site({ mercadopago_enabled: 0 });
    const src = source(on, async () => true);
    const first = await publishBusiness(s.client, src);
    assert.equal(first.status, "publicado");
    assert.ok(first.fields.includes("Mercado Pago"));
    assert.equal(s.puts.at(-1)?.mercadopago_enabled, true);
    const count = s.puts.length;
    assert.equal((await publishBusiness(s.client, src)).status, "sin_cambios");
    assert.equal(s.puts.length, count);
  });

  it("si falla la lectura de credenciales publica el resto sin tocar Mercado Pago", async () => {
    const s = site({ mercadopago_enabled: 1 });
    const out = await publishBusiness(s.client, source(on, async () => { throw new Error("base caída"); }));
    assert.equal(out.status, "publicado");
    assert.ok(!("mercadopago_enabled" in s.puts[0]));
  });
});

describe("lectura estricta de credenciales", () => {
  const stored = new Map([["mp_access_token", "APP_USR-inventado"], ["mp_webhook_secret", "secreto-inventado"], ["mp_public_url", "https://app.example"]]);
  it("usa la regla del checkout: token, secreto y URL", async () => {
    assert.equal(await mpReadyStrict({}, async () => stored), true);
    assert.equal(await mpReadyStrict({}, async () => new Map()), false);
  });
  it("si no se puede leer, lanza en vez de decir que no hay", async () => {
    await assert.rejects(mpReadyStrict({}, async () => { throw new Error("base caída"); }));
  });
});

describe("cambios que disparan la publicación", () => {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  it("medios de pago y credenciales llaman a publishBusinessChange", () => {
    assert.equal(read("src/app/api/admin/mercadopago/medios/route.ts").split("publishBusinessChange()").length - 1, 1);
    assert.equal(read("src/app/api/admin/mercadopago/route.ts").split("publishBusinessChange()").length - 1, 2);
  });
});
